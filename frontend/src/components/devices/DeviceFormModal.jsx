import { memo, useState, useEffect } from 'react';
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from '@headlessui/react';
import { EyeIcon, EyeOffIcon } from 'lucide-react';

const DeviceFormModal = memo(function DeviceFormModal({
  isOpen,
  onClose,
  onSubmit,
  editingDevice,
  formData,
  setFormData,
  formStyles,
}) {
  const [showPassword, setShowPassword] = useState(false);
  const [showEnablePassword, setShowEnablePassword] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setShowPassword(false);
      setShowEnablePassword(false);
    }
  }, [isOpen]);

  return (
    <Dialog open={isOpen} onClose={onClose} className="relative z-50">
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-gray-900/50 backdrop-blur-sm transition duration-200 ease-out data-[closed]:opacity-0"
      />
      <div className="fixed inset-0 flex items-center justify-center p-4 overflow-y-auto modal-scrollbar">
        <DialogPanel
          transition
          className={`bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-2xl w-full max-h-[90vh] overflow-y-auto modal-scrollbar transition duration-200 ease-smooth data-[closed]:opacity-0 data-[closed]:scale-95 data-[closed]:translate-y-2 ${formStyles.modalWidth}`}
        >
          <form onSubmit={onSubmit}>
            <div className={`border-b border-gray-100 dark:border-gray-700 ${formStyles.modalPadding}`}>
              <DialogTitle as="h3" className="text-lg font-semibold text-gray-900 dark:text-white">
                {editingDevice ? 'Edit Device' : 'Add New Device'}
              </DialogTitle>
              <p className={`${formStyles.labelSize} text-gray-500 dark:text-gray-400 mt-1`}>
                {editingDevice ? 'Update device configuration' : 'Configure a new network device'}
              </p>
            </div>

            <div className={`${formStyles.modalPadding} ${formStyles.formGap}`}>
              <div className={`grid grid-cols-1 md:grid-cols-2 ${formStyles.gridGap}`}>
                <div>
                  <label
                    htmlFor="device-name"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Name *
                  </label>
                  <input
                    id="device-name"
                    type="text"
                    required
                    className="input mt-1"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  />
                </div>

                <div>
                  <label
                    htmlFor="device-type"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Type *
                  </label>
                  <select
                    id="device-type"
                    required
                    className="input mt-1"
                    value={formData.type}
                    onChange={(e) => {
                      const newType = e.target.value;
                      setFormData({
                        ...formData,
                        type: newType,
                        layer: newType === 'switch' ? 'layer-2' : undefined,
                      });
                    }}
                  >
                    <option value="switch">Switch</option>
                    <option value="router">Router</option>
                    <option value="ios-xe">Cisco IOS-XE</option>
                    <option value="nexus">Nexus (NX-OS)</option>
                  </select>
                </div>
              </div>

              {formData.type === 'switch' && (
                <div>
                  <label
                    htmlFor="device-layer"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Switch Layer *
                  </label>
                  <select
                    id="device-layer"
                    required
                    className="input mt-1"
                    value={formData.layer || 'layer-2'}
                    onChange={(e) => setFormData({ ...formData, layer: e.target.value })}
                  >
                    <option value="layer-2">Layer 2 (Data Link)</option>
                    <option value="layer-3">Layer 3 (Network/Routing)</option>
                  </select>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    Layer 2: Switching only • Layer 3: Switching + Routing capabilities
                  </p>
                </div>
              )}

              <div className={`grid grid-cols-1 md:grid-cols-2 ${formStyles.gridGap}`}>
                <div>
                  <label
                    htmlFor="device-ip"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    IP Address *
                  </label>
                  <input
                    id="device-ip"
                    type="text"
                    required
                    placeholder="192.168.1.1"
                    className="input mt-1 font-mono tabular-nums"
                    value={formData.ip_address}
                    onChange={(e) => setFormData({ ...formData, ip_address: e.target.value })}
                  />
                </div>

                <div>
                  <label
                    htmlFor="device-ssh-port"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    SSH Port
                  </label>
                  <input
                    id="device-ssh-port"
                    type="number"
                    min="1"
                    max="65535"
                    className="input mt-1 tabular-nums"
                    value={formData.ssh_port}
                    onChange={(e) => {
                      const parsed = parseInt(e.target.value, 10);
                      setFormData({ ...formData, ssh_port: Number.isNaN(parsed) ? '' : parsed });
                    }}
                  />
                </div>
              </div>

              <div className={`grid grid-cols-1 md:grid-cols-2 ${formStyles.gridGap}`}>
                <div>
                  <label
                    htmlFor="device-protocol"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Automation Protocol
                  </label>
                  <select
                    id="device-protocol"
                    className="input mt-1"
                    value={formData.protocol || 'ssh'}
                    onChange={(e) => setFormData({ ...formData, protocol: e.target.value })}
                  >
                    <option value="ssh">SSH (CLI)</option>
                    <option value="restconf">RESTCONF (HTTPS YANG)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="device-api-port"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    {formData.protocol === 'restconf' ? 'RESTCONF HTTPS Port' : 'API Port (Optional)'}
                  </label>
                  <input
                    id="device-api-port"
                    type="number"
                    min="1"
                    max="65535"
                    className="input mt-1 tabular-nums"
                    value={formData.api_port ?? 443}
                    onChange={(e) => {
                      const parsed = parseInt(e.target.value, 10);
                      setFormData({ ...formData, api_port: Number.isNaN(parsed) ? '' : parsed });
                    }}
                  />
                </div>
              </div>

              <div className={`grid grid-cols-1 md:grid-cols-2 ${formStyles.gridGap}`}>
                <div>
                  <label
                    htmlFor="device-username"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Username *
                  </label>
                  <input
                    id="device-username"
                    type="text"
                    required
                    className="input mt-1"
                    value={formData.username}
                    onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                  />
                </div>

                <div>
                  <label
                    htmlFor="device-password"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Password {!editingDevice && '*'}
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="device-password"
                      type={showPassword ? 'text' : 'password'}
                      required={!editingDevice}
                      autoComplete="new-password"
                      className="input pr-10"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      placeholder={editingDevice ? 'Keep current' : ''}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute inset-y-0 right-0 flex items-center px-2.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      title={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                    </button>
                  </div>
                  {editingDevice && (
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                      Leave blank to keep current
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="device-enable-password"
                  className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                >
                  Enable Password (optional)
                </label>
                <div className="relative mt-1">
                  <input
                    id="device-enable-password"
                    type={showEnablePassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    className="input pr-10"
                    value={formData.enable_password}
                    onChange={(e) =>
                      setFormData({ ...formData, enable_password: e.target.value })
                    }
                    placeholder={
                      editingDevice
                        ? 'Keep current (or blank if not required)'
                        : 'Optional privileged EXEC secret'
                    }
                  />
                  <button
                    type="button"
                    onClick={() => setShowEnablePassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center px-2.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                    aria-label={showEnablePassword ? 'Hide enable password' : 'Show enable password'}
                    title={showEnablePassword ? 'Hide enable password' : 'Show enable password'}
                  >
                    {showEnablePassword ? (
                      <EyeOffIcon className="h-4 w-4" />
                    ) : (
                      <EyeIcon className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="device-description"
                  className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                >
                  Description
                </label>
                <textarea
                  id="device-description"
                  className="input mt-1"
                  rows={formStyles.textareaRows}
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                />
              </div>

              <div className={`grid grid-cols-1 md:grid-cols-2 ${formStyles.gridGap}`}>
                <div>
                  <label
                    htmlFor="device-location"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Location
                  </label>
                  <input
                    id="device-location"
                    type="text"
                    placeholder="Data Center A"
                    className="input mt-1"
                    value={formData.location}
                    onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                  />
                </div>

                <div>
                  <label
                    htmlFor="device-model"
                    className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                  >
                    Model
                  </label>
                  <input
                    id="device-model"
                    type="text"
                    placeholder="Cisco 2960"
                    className="input mt-1"
                    value={formData.model}
                    onChange={(e) => setFormData({ ...formData, model: e.target.value })}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="device-status"
                  className={`block ${formStyles.labelSize} font-medium text-gray-700 dark:text-gray-300`}
                >
                  Status
                </label>
                <select
                  id="device-status"
                  className="input mt-1"
                  value={formData.status}
                  onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="maintenance">Maintenance</option>
                </select>
              </div>

              <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-700">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    id="device-allow-legacy-ssh"
                    type="checkbox"
                    className="mt-0.5 rounded border-gray-300 dark:border-gray-600 text-amber-600 focus:ring-amber-500"
                    checked={Boolean(formData.allow_legacy_ssh)}
                    onChange={(e) =>
                      setFormData({ ...formData, allow_legacy_ssh: e.target.checked })
                    }
                  />
                  <div>
                    <span className={`block ${formStyles.labelSize} font-medium text-gray-800 dark:text-gray-200`}>
                      Allow Legacy SSH Algorithms
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      Modern SSH ciphers/KEX are enforced by default. Enable only for legacy Cisco IOS hardware requiring 3DES/CBC, SHA-1/MD5, DH Group 1, or ssh-dss.
                    </span>
                  </div>
                </label>
              </div>
            </div>

            <div
              className={`${formStyles.modalPadding} bg-gray-50 dark:bg-gray-900 border-t border-gray-100 dark:border-gray-700 flex justify-end space-x-3 rounded-b-2xl`}
            >
              <button
                type="button"
                onClick={onClose}
                className={`btn btn-secondary ${formStyles.buttonSize}`}
              >
                Cancel
              </button>
              <button type="submit" className={`btn btn-primary ${formStyles.buttonSize}`}>
                {editingDevice ? 'Update Device' : 'Add Device'}
              </button>
            </div>
          </form>
        </DialogPanel>
      </div>
    </Dialog>
  );
});

export default DeviceFormModal;
