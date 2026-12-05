import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { normalizeRole, hasRole as checkHasRole, canPerform } from '../utils/rbac';

const AuthContext = createContext(null);

// Ensure HttpOnly refresh cookie is included on API calls across origins
axios.defaults.withCredentials = true;

// Keep short-lived access token strictly in JS memory (never persisted in localStorage)
let inMemoryAccessToken = null;
// Single-flight promise prevents parallel 401 responses from double-rotating the refresh cookie
let refreshInFlightPromise = null;

const getToken = () => inMemoryAccessToken;

function setInMemoryToken(token) {
  inMemoryAccessToken = token || null;
  if (!axios.defaults.headers) {
    axios.defaults.headers = {};
  }
  if (!axios.defaults.headers.common) {
    axios.defaults.headers.common = {};
  }
  if (inMemoryAccessToken) {
    axios.defaults.headers.common['Authorization'] = `Bearer ${inMemoryAccessToken}`;
  } else {
    delete axios.defaults.headers.common['Authorization'];
  }
}

function isOnOAuthCallbackWithCode() {
  try {
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    return (
      (hash.includes('/auth/callback') && hash.includes('code=')) ||
      (window.location.pathname.includes('/auth/callback') && search.includes('code='))
    );
  } catch {
    return false;
  }
}

function purgeLegacyLocalStorageTokens() {
  try {
    localStorage.removeItem('authToken');
    localStorage.removeItem('refreshToken');
  } catch {
    // Ignore storage access errors in restricted environments
  }
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [policy, setPolicy] = useState({ requireChangeApproval: false });
  const [loading, setLoading] = useState(true);

  const clearAuthState = useCallback(() => {
    setInMemoryToken(null);
    setUser(null);
  }, []);

  /**
   * Single-flight refresh using the HttpOnly refresh session cookie.
   * Returns { success, token, user, policy }.
   */
  const refreshAccessToken = useCallback(async () => {
    if (refreshInFlightPromise) {
      return refreshInFlightPromise;
    }

    refreshInFlightPromise = (async () => {
      try {
        const response = await axios.post('/auth/refresh', {}, { withCredentials: true });
        if (response.data?.success && response.data?.token) {
          setInMemoryToken(response.data.token);
          if (response.data.user) {
            setUser(response.data.user);
          }
          if (response.data.policy) {
            setPolicy(response.data.policy);
          }
          return {
            success: true,
            token: response.data.token,
            user: response.data.user || null,
          };
        }
        return { success: false };
      } catch {
        return { success: false };
      } finally {
        refreshInFlightPromise = null;
      }
    })();

    return refreshInFlightPromise;
  }, []);

  const logout = useCallback(async () => {
    try {
      await axios.post('/auth/logout', {}, { withCredentials: true });
    } catch {
      // Ignore network/expired-session errors during logout
    } finally {
      purgeLegacyLocalStorageTokens();
      clearAuthState();
    }
  }, [clearAuthState]);

  const logoutAll = useCallback(async () => {
    try {
      await axios.post('/auth/logout-all', {}, { withCredentials: true });
    } catch {
      // Ignore logout-all errors
    } finally {
      purgeLegacyLocalStorageTokens();
      clearAuthState();
    }
  }, [clearAuthState]);

  const fetchUser = useCallback(async () => {
    try {
      if (!getToken()) {
        const refreshed = await refreshAccessToken();
        if (!refreshed.success) {
          clearAuthState();
          return null;
        }
        if (refreshed.user) {
          return refreshed.user;
        }
      }

      const response = await axios.get('/auth/me', { withCredentials: true });
      if (response.data?.success && response.data?.user) {
        setUser(response.data.user);
        if (response.data.policy) {
          setPolicy(response.data.policy);
        }
        return response.data.user;
      }
      clearAuthState();
      return null;
    } catch (err) {
      if (err.response?.status === 401 && err.response?.data?.code === 'TOKEN_EXPIRED') {
        const refreshed = await refreshAccessToken();
        if (refreshed.success) {
          if (refreshed.user) return refreshed.user;
          const retry = await axios.get('/auth/me', { withCredentials: true }).catch(() => null);
          if (retry?.data?.success && retry.data?.user) {
            setUser(retry.data.user);
            if (retry.data.policy) setPolicy(retry.data.policy);
            return retry.data.user;
          }
        }
      }

      if (err.response?.status === 401 || err.response?.status === 403) {
        clearAuthState();
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, [clearAuthState, refreshAccessToken]);

  const loginWithGoogle = useCallback(() => {
    const apiBaseUrl = axios.defaults.baseURL || 'http://localhost:3001/api';
    window.location.href = `${apiBaseUrl}/auth/google`;
  }, []);

  /**
   * Exchange a 30-second one-time OAuth authorization code for an in-memory access token
   * and an HttpOnly refresh session cookie.
   */
  const exchangeAuthCode = useCallback(async (code) => {
    if (!code) return false;
    setLoading(true);
    try {
      const response = await axios.post(
        '/auth/exchange',
        { code },
        { withCredentials: true }
      );
      if (response.data?.success && response.data?.token && response.data?.user) {
        purgeLegacyLocalStorageTokens();
        setInMemoryToken(response.data.token);
        setUser(response.data.user);
        if (response.data.policy) {
          setPolicy(response.data.policy);
        }
        return true;
      }
      clearAuthState();
      return false;
    } catch (err) {
      console.error('Auth code exchange failed:', err);
      clearAuthState();
      return false;
    } finally {
      setLoading(false);
    }
  }, [clearAuthState]);

  const updatePreferences = useCallback(async (preferences) => {
    const response = await axios.put('/auth/preferences', preferences, {
      withCredentials: true,
    });
    if (response.data?.success && response.data?.user) {
      setUser(response.data.user);
      return response.data.user;
    }
    return null;
  }, []);

  const role = user ? normalizeRole(user.role) : null;
  const isAuthenticated = Boolean(user);
  const isAdmin = role === 'admin';

  const hasRole = useCallback(
    (...roles) => {
      if (!role) return false;
      return checkHasRole(role, ...roles);
    },
    [role]
  );

  const can = useCallback(
    (permission) => {
      if (!role) return false;
      return canPerform(role, permission, policy);
    },
    [role, policy]
  );

  // Bootstrap session via HttpOnly refresh cookie (unless OAuth callback is actively exchanging a code)
  useEffect(() => {
    purgeLegacyLocalStorageTokens();
    if (isOnOAuthCallbackWithCode()) {
      return;
    }
    fetchUser();
  }, [fetchUser]);

  // Single-flight Axios 401 auto-refresh interceptor
  useEffect(() => {
    if (!axios.interceptors?.response) {
      return;
    }

    const interceptor = axios.interceptors.response.use(
      (response) => response,
      async (error) => {
        const originalRequest = error.config;
        const requestUrl = String(originalRequest?.url || '');
        const isAuthLifecycleEndpoint =
          requestUrl.includes('/auth/refresh') ||
          requestUrl.includes('/auth/exchange') ||
          requestUrl.includes('/auth/logout');

        if (
          error.response?.status === 401 &&
          error.response?.data?.code === 'TOKEN_EXPIRED' &&
          originalRequest &&
          !originalRequest._retry &&
          !isAuthLifecycleEndpoint
        ) {
          originalRequest._retry = true;
          const refreshed = await refreshAccessToken();

          if (refreshed.success && refreshed.token) {
            originalRequest.headers = originalRequest.headers || {};
            originalRequest.headers['Authorization'] = `Bearer ${refreshed.token}`;
            return axios(originalRequest);
          }

          clearAuthState();
        }

        return Promise.reject(error);
      }
    );

    return () => {
      if (axios.interceptors?.response) {
        axios.interceptors.response.eject(interceptor);
      }
    };
  }, [refreshAccessToken, clearAuthState]);

  const value = useMemo(
    () => ({
      user,
      role,
      policy,
      loading,
      error: null,
      isAuthenticated,
      isAdmin,
      hasRole,
      can,
      loginWithGoogle,
      exchangeAuthCode,
      logout,
      logoutAll,
      fetchUser,
      updatePreferences,
      getToken,
    }),
    [
      user,
      role,
      policy,
      loading,
      isAuthenticated,
      isAdmin,
      hasRole,
      can,
      loginWithGoogle,
      exchangeAuthCode,
      logout,
      logoutAll,
      fetchUser,
      updatePreferences,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export default AuthContext;
