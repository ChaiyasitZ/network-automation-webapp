import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import toast from 'react-hot-toast';

const ERROR_MESSAGES = {
  email_domain_not_allowed: 'Your email domain is not authorized to access this workspace.',
  account_deactivated: 'Your account has been deactivated. Contact a workspace administrator.',
  invalid_oauth_state: 'Sign-in session expired or invalid. Please try signing in again.',
  auth_failed: 'Google authentication failed. Please try again.',
  token_generation_failed: 'Failed to initialize session. Please try again.',
};

function AuthCallback() {
  const { exchangeAuthCode, isAuthenticated, loading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const processedRef = useRef(false);

  // Process one-time OAuth authorization code (no JWTs in URL)
  useEffect(() => {
    if (processedRef.current) return;
    processedRef.current = true;

    const processCallback = async () => {
      const code = searchParams.get('code');
      const error = searchParams.get('error');

      if (error) {
        toast.error(ERROR_MESSAGES[error] || `Authentication failed: ${error.replace(/_/g, ' ')}`);
        navigate('/login', { replace: true });
        return;
      }

      if (code) {
        const success = await exchangeAuthCode(code);
        if (!success) {
          toast.error('Authorization code expired or invalid. Please sign in again.');
          navigate('/login', { replace: true });
        }
      } else {
        navigate('/login', { replace: true });
      }
    };

    processCallback();
  }, [searchParams, exchangeAuthCode, navigate]);

  useEffect(() => {
    if (isAuthenticated && !loading) {
      toast.success('Welcome back!');
      navigate('/dashboard', { replace: true });
    }
  }, [isAuthenticated, loading, navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900">
      <div className="text-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
        <p className="text-gray-600 dark:text-gray-400">Completing sign in...</p>
      </div>
    </div>
  );
}

export default AuthCallback;
