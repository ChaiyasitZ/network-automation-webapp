import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';

const AuthContext = createContext(null);

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

const getToken = () => localStorage.getItem('authToken');
const getRefreshToken = () => localStorage.getItem('refreshToken');

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const setAuthHeader = useCallback((token) => {
    if (!axios.defaults.headers) {
      axios.defaults.headers = {};
    }
    if (!axios.defaults.headers.common) {
      axios.defaults.headers.common = {};
    }

    if (token) {
      axios.defaults.headers.common['Authorization'] = `Bearer ${token}`;
    } else {
      delete axios.defaults.headers.common['Authorization'];
    }
  }, []);

  const refreshAccessToken = useCallback(async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return false;

    try {
      const response = await axios.post('/auth/refresh', { refreshToken });
      if (response.data.success) {
        localStorage.setItem('authToken', response.data.token);
        localStorage.setItem('refreshToken', response.data.refreshToken);
        setAuthHeader(response.data.token);
        return true;
      }
    } catch (err) {
      console.error('Token refresh failed:', err);
    }
    return false;
  }, [setAuthHeader]);

  const logout = useCallback(async () => {
    try {
      const token = getToken();
      if (token) {
        await axios.post('/auth/logout');
      }
    } catch {
      // Ignore logout errors
    } finally {
      localStorage.removeItem('authToken');
      localStorage.removeItem('refreshToken');
      setAuthHeader(null);
      setUser(null);
    }
  }, [setAuthHeader]);

  const fetchUser = useCallback(async () => {
    const token = getToken();
    if (!token) {
      setLoading(false);
      return null;
    }

    try {
      setAuthHeader(token);
      const response = await axios.get('/auth/me');
      if (response.data.success) {
        setUser(response.data.user);
        return response.data.user;
      }
    } catch (err) {
      console.error('Failed to fetch user:', err);

      if (err.response?.status === 401 && err.response?.data?.code === 'TOKEN_EXPIRED') {
        const refreshed = await refreshAccessToken();
        if (refreshed) {
          return fetchUser();
        }
      }

      if (err.response?.status === 401 || err.response?.status === 403) {
        await logout();
      }
    } finally {
      setLoading(false);
    }
    return null;
  }, [setAuthHeader, refreshAccessToken, logout]);

  const loginWithGoogle = useCallback(() => {
    const apiBaseUrl = axios.defaults.baseURL || 'http://localhost:3001/api';
    window.location.href = `${apiBaseUrl}/auth/google`;
  }, []);

  const handleAuthCallback = useCallback(async (token, refreshToken) => {
    if (token) {
      localStorage.setItem('authToken', token);
      if (refreshToken) {
        localStorage.setItem('refreshToken', refreshToken);
      }
      setAuthHeader(token);

      for (let attempt = 1; attempt <= 3; attempt++) {
        const fetched = await fetchUser();
        if (fetched) return true;
        if (attempt < 3) {
          await new Promise(r => setTimeout(r, 1500 * attempt));
        }
      }
      return !!getToken();
    }
    return false;
  }, [fetchUser, setAuthHeader]);

  const updatePreferences = useCallback(async (preferences) => {
    const response = await axios.put('/auth/preferences', preferences);
    if (response.data.success) {
      setUser(response.data.user);
      return response.data.user;
    }
    return null;
  }, []);

  const isAuthenticated = !!user;
  const isAdmin = user?.role === 'admin';

  useEffect(() => {
    fetchUser();
  }, [fetchUser]);

  useEffect(() => {
    if (!axios.interceptors?.response) {
      return;
    }

    const interceptor = axios.interceptors.response.use(
      (response) => response,
      async (error) => {
        const originalRequest = error.config;

        if (
          error.response?.status === 401 &&
          error.response?.data?.code === 'TOKEN_EXPIRED' &&
          !originalRequest._retry
        ) {
          originalRequest._retry = true;
          const refreshed = await refreshAccessToken();

          if (refreshed) {
            const token = getToken();
            originalRequest.headers['Authorization'] = `Bearer ${token}`;
            return axios(originalRequest);
          }
        }

        return Promise.reject(error);
      }
    );

    return () => {
      if (axios.interceptors?.response) {
        axios.interceptors.response.eject(interceptor);
      }
    };
  }, [refreshAccessToken]);

  const value = useMemo(() => ({
    user,
    loading,
    error: null,
    isAuthenticated,
    isAdmin,
    loginWithGoogle,
    handleAuthCallback,
    logout,
    fetchUser,
    updatePreferences,
    getToken
  }), [user, loading, isAuthenticated, isAdmin, loginWithGoogle, handleAuthCallback, logout, fetchUser, updatePreferences]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
