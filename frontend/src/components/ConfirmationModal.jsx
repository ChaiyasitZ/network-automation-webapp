import { AlertTriangleIcon, CheckCircleIcon, XCircleIcon, InfoIcon, X } from 'lucide-react';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle, DialogDescription } from '@headlessui/react';

function ConfirmationModal({ 
  isOpen, 
  onClose, 
  onConfirm, 
  title, 
  message, 
  confirmText = 'Confirm', 
  cancelText = 'Cancel', 
  type = 'warning', // 'warning', 'danger', 'info', 'success'
  loading = false,
  loadingText = 'Processing...'
}) {
  const getTypeStyles = () => {
    switch (type) {
      case 'danger':
        return {
          icon: <XCircleIcon className="h-6 w-6 text-red-600 dark:text-red-400" />,
          iconBg: 'bg-red-100 dark:bg-red-900/40',
          titleColor: 'text-red-900 dark:text-red-300'
        };
      case 'success':
        return {
          icon: <CheckCircleIcon className="h-6 w-6 text-green-600 dark:text-green-400" />,
          iconBg: 'bg-green-100 dark:bg-green-900/40',
          titleColor: 'text-green-900 dark:text-green-300'
        };
      case 'info':
        return {
          icon: <InfoIcon className="h-6 w-6 text-blue-600 dark:text-blue-400" />,
          iconBg: 'bg-blue-100 dark:bg-blue-900/40',
          titleColor: 'text-blue-900 dark:text-blue-300'
        };
      default: // warning
        return {
          icon: <AlertTriangleIcon className="h-6 w-6 text-yellow-600 dark:text-yellow-400" />,
          iconBg: 'bg-yellow-100 dark:bg-yellow-900/40',
          titleColor: 'text-yellow-900 dark:text-yellow-300'
        };
    }
  };

  const getConfirmButtonClass = (modalType) => {
    switch (modalType) {
      case 'danger':
        return 'btn-danger';
      case 'success':
        return 'btn-success';
      case 'info':
        return 'btn-info';
      default: // warning
        return 'btn-warning';
    }
  };

  const styles = getTypeStyles();

  const handleConfirm = () => {
    if (loading) return;
    onConfirm();
  };

  const handleCancel = () => {
    if (loading) return;
    onClose();
  };

  return (
    <Dialog
      open={isOpen}
      onClose={handleCancel}
      className="relative z-50"
    >
      {/* Backdrop */}
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-black/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
      />

      {/* Modal container */}
      <div className="fixed inset-0 overflow-y-auto overlay-scrollbar flex items-center justify-center p-4">
        {/* Modal Panel */}
        <DialogPanel
          transition
          className="relative bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl px-6 pt-6 pb-4 text-left overflow-hidden shadow-2xl transform transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2 max-w-lg w-full"
        >
          {/* Close button */}
          <div className="absolute top-4 right-4">
            <button
              type="button"
              onClick={handleCancel}
              disabled={loading}
              className="rounded-md p-1 bg-transparent text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-offset-2 dark:focus:ring-offset-gray-800 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-200"
              aria-label="Close modal"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="sm:flex sm:items-start">
            {/* Icon */}
            <div className={`mx-auto flex-shrink-0 flex items-center justify-center h-12 w-12 rounded-full ${styles.iconBg} sm:mx-0 sm:h-10 sm:w-10`}>
              {styles.icon}
            </div>
            
            {/* Content */}
            <div className="mt-3 text-center sm:mt-0 sm:ml-4 sm:text-left flex-1">
              <DialogTitle 
                as="h3"
                id="modal-title"
                className={`text-lg leading-6 font-semibold ${styles.titleColor}`}
              >
                {title}
              </DialogTitle>
              <div className="mt-2">
                <DialogDescription 
                  as="p"
                  id="modal-description"
                  className="text-sm text-gray-600 dark:text-gray-300 whitespace-pre-line leading-relaxed"
                >
                  {message}
                </DialogDescription>
              </div>
            </div>
          </div>
          
          {/* Actions */}
          <div className="mt-6 pt-4 border-t border-gray-100 dark:border-gray-700 sm:flex sm:flex-row-reverse sm:gap-3">
            <button
              type="button"
              onClick={handleConfirm}
              disabled={loading}
              className={`btn btn-md w-full sm:w-auto disabled:opacity-50 disabled:cursor-not-allowed ${getConfirmButtonClass(type)}`}
            >
              {loading ? (
                <>
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                  <span>{loadingText}</span>
                </>
              ) : (
                confirmText
              )}
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={loading}
              className="btn btn-secondary btn-md w-full sm:w-auto mt-3 sm:mt-0 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {cancelText}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

export default ConfirmationModal;