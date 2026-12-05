import { memo, useState, useRef, useEffect } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import DeviceIcon from '../DeviceIcon';

const DeviceMultiSelector = memo(function DeviceMultiSelector({
  devices = [],
  selectedDevices = [],
  onChange,
  labelSize = 'text-sm',
}) {
  const [showDropdown, setShowDropdown] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setShowDropdown(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const toggleAll = (checked) => {
    if (checked) {
      onChange(devices.map((d) => d.id || d._id));
    } else {
      onChange([]);
    }
  };

  const toggleDevice = (deviceId, checked) => {
    if (checked) {
      onChange([...selectedDevices, deviceId]);
    } else {
      onChange(selectedDevices.filter((id) => id !== deviceId));
    }
  };

  return (
    <div>
      <label className={`block ${labelSize} font-medium text-gray-700 dark:text-gray-300 mb-1`}>
        Select Device(s)
      </label>
      <div className="relative" ref={dropdownRef}>
        <button
          type="button"
          onClick={() => setShowDropdown((prev) => !prev)}
          className="input w-full text-left flex items-center justify-between"
        >
          {selectedDevices.length > 0 ? (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <span className="inline-flex items-center justify-center h-5 min-w-[1.25rem] px-1.5 text-xs font-bold bg-blue-600 text-white rounded-full tabular-nums">
                {selectedDevices.length}
              </span>
              <span className="truncate">
                {selectedDevices.length === 1
                  ? devices.find((d) => (d.id || d._id) === selectedDevices[0])?.name || 'Selected'
                  : `${selectedDevices.length} devices selected`}
              </span>
            </div>
          ) : (
            <span className="text-gray-500 dark:text-gray-400">Choose device(s)...</span>
          )}
          <ChevronDownIcon
            className={`h-5 w-5 text-gray-400 transition-transform duration-200 flex-shrink-0 ${
              showDropdown ? 'rotate-180' : ''
            }`}
          />
        </button>

        {showDropdown && (
          <div className="absolute z-50 w-full mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-lg max-h-64 overflow-y-auto custom-scrollbar animate-dropdown-in origin-top">
            <div className="px-4 py-2 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between sticky top-0 bg-white dark:bg-gray-800 z-10">
              <label className="flex items-center gap-2 cursor-pointer text-sm text-gray-600 dark:text-gray-400">
                <input
                  type="checkbox"
                  checked={selectedDevices.length === devices.length && devices.length > 0}
                  onChange={(e) => toggleAll(e.target.checked)}
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                Select All
              </label>
              {selectedDevices.length > 0 && (
                <button
                  type="button"
                  onClick={() => onChange([])}
                  className="text-xs text-gray-500 hover:text-red-500 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
            {devices.map((device) => {
              const id = device.id || device._id;
              const isSelected = selectedDevices.includes(id);
              return (
                <label
                  key={id}
                  className={`px-4 py-3 hover:bg-blue-50 dark:hover:bg-blue-900/30 cursor-pointer flex items-center gap-3 transition-colors ${
                    isSelected ? 'bg-blue-50 dark:bg-blue-900/30' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={(e) => toggleDevice(id, e.target.checked)}
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div
                    className={`p-1.5 rounded-lg ${
                      device.status === 'active'
                        ? 'bg-green-100 dark:bg-green-900/50'
                        : device.status === 'inactive'
                          ? 'bg-red-100 dark:bg-red-900/50'
                          : 'bg-amber-100 dark:bg-amber-900/50'
                    }`}
                  >
                    <DeviceIcon
                      deviceType={device.type}
                      layer={device.layer}
                      className={`h-5 w-5 ${
                        device.status === 'active'
                          ? 'text-green-600 dark:text-green-400'
                          : device.status === 'inactive'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-600 dark:text-amber-400'
                      }`}
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-gray-900 dark:text-white truncate">
                      {device.name}
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                      {device.type}
                      {device.layer ? ` (${device.layer === 'layer-2' ? 'L2' : 'L3'})` : ''} •{' '}
                      <span className="font-mono tabular-nums">{device.ip_address}</span>
                    </div>
                  </div>
                  {device.status === 'active' && (
                    <span className="w-2 h-2 bg-green-500 rounded-full flex-shrink-0" />
                  )}
                </label>
              );
            })}
          </div>
        )}
      </div>
      <input type="hidden" value={selectedDevices.length > 0 ? 'ok' : ''} required />
    </div>
  );
});

export default DeviceMultiSelector;
