/**
 * Utility Functions Tests
 * Shared device validation schema tests
 */
import { describe, test, expect } from '@jest/globals';
import { deviceSchema } from '../validators/deviceValidator.js';

describe('Device Validation Schema', () => {
  describe('valid devices', () => {
    test('should validate a valid router', () => {
      const device = {
        name: 'Test Router',
        type: 'router',
        ip_address: '192.168.1.1',
        username: 'admin',
        password: 'password123'
      };
      
      const { error, value } = deviceSchema.validate(device);
      
      expect(error).toBeUndefined();
      expect(value.name).toBe('Test Router');
      expect(value.type).toBe('router');
      expect(value.ssh_port).toBe(22); // default
      expect(value.status).toBe('active'); // default
    });

    test('should validate a valid switch with layer', () => {
      const device = {
        name: 'Test Switch',
        type: 'switch',
        layer: 'layer-2',
        ip_address: '192.168.1.2',
        username: 'admin',
        password: 'password123'
      };
      
      const { error, value } = deviceSchema.validate(device);
      
      expect(error).toBeUndefined();
      expect(value.layer).toBe('layer-2');
    });

    test('should validate a valid nexus device', () => {
      const device = {
        name: 'Nexus Switch',
        type: 'nexus',
        ip_address: '192.168.1.3',
        ssh_port: 22,
        username: 'admin',
        password: 'password123'
      };
      
      const { error, value } = deviceSchema.validate(device);
      
      expect(error).toBeUndefined();
      expect(value.ssh_port).toBe(22);
    });

    test('should validate a valid ios-xe device', () => {
      const device = {
        name: 'Catalyst 9300',
        type: 'ios-xe',
        ip_address: '192.168.1.4',
        username: 'admin',
        password: 'password123',
      };

      const { error, value } = deviceSchema.validate(device);

      expect(error).toBeUndefined();
      expect(value.type).toBe('ios-xe');
    });

    test('should accept all valid statuses', () => {
      const statuses = ['active', 'inactive', 'maintenance', 'error'];
      
      for (const status of statuses) {
        const device = {
          name: 'Test Device',
          type: 'router',
          ip_address: '192.168.1.1',
          username: 'admin',
          password: 'pass',
          status
        };
        
        const { error } = deviceSchema.validate(device);
        expect(error).toBeUndefined();
      }
    });
  });

  describe('invalid devices', () => {
    test('should reject device without name', () => {
      const device = {
        type: 'router',
        ip_address: '192.168.1.1',
        username: 'admin',
        password: 'password123'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('name');
    });

    test('should reject device without type', () => {
      const device = {
        name: 'Test Device',
        ip_address: '192.168.1.1',
        username: 'admin',
        password: 'password123'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('type');
    });

    test('should reject device with invalid type', () => {
      const device = {
        name: 'Test Device',
        type: 'invalid-type',
        ip_address: '192.168.1.1',
        username: 'admin',
        password: 'password123'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('type');
    });

    test('should reject device with invalid IP address', () => {
      const device = {
        name: 'Test Device',
        type: 'router',
        ip_address: 'not-an-ip',
        username: 'admin',
        password: 'password123'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('ip_address');
    });

    test('should reject name longer than 255 characters', () => {
      const device = {
        name: 'A'.repeat(256),
        type: 'router',
        ip_address: '192.168.1.1',
        username: 'admin',
        password: 'password123'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('name');
    });

    test('should reject invalid port numbers', () => {
      const device = {
        name: 'Test Device',
        type: 'router',
        ip_address: '192.168.1.1',
        ssh_port: 70000, // Invalid port
        username: 'admin',
        password: 'password123'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('ssh_port');
    });

    test('should reject layer for non-switch types', () => {
      const device = {
        name: 'Test Router',
        type: 'router',
        layer: 'layer-2', // Not allowed for router
        ip_address: '192.168.1.1',
        username: 'admin',
        password: 'password123'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('layer');
    });

    test('should reject invalid status', () => {
      const device = {
        name: 'Test Device',
        type: 'router',
        ip_address: '192.168.1.1',
        username: 'admin',
        password: 'pass',
        status: 'invalid-status'
      };
      
      const { error } = deviceSchema.validate(device);
      
      expect(error).toBeDefined();
      expect(error.details[0].path).toContain('status');
    });
  });

  describe('IP address validation', () => {
    test('should accept valid routable/private IPv4 addresses', () => {
      const prevCidrs = process.env.ALLOWED_DEVICE_CIDRS;
      process.env.ALLOWED_DEVICE_CIDRS = '';
      try {
        const validIPs = [
          '192.168.1.1',
          '10.0.0.1',
          '172.16.0.1',
          '198.51.100.10',
          '10.255.255.1'
        ];
        
        for (const ip of validIPs) {
          const device = {
            name: 'Test',
            type: 'router',
            ip_address: ip,
            username: 'admin',
            password: 'pass'
          };
          
          const { error } = deviceSchema.validate(device);
          expect(error).toBeUndefined();
        }
      } finally {
        if (prevCidrs === undefined) {
          delete process.env.ALLOWED_DEVICE_CIDRS;
        } else {
          process.env.ALLOWED_DEVICE_CIDRS = prevCidrs;
        }
      }
    });

    test('should reject SSRF-blocked IP addresses (loopback, metadata, unspecified, multicast, broadcast)', () => {
      const blockedIPs = [
        '127.0.0.1',
        '169.254.169.254',
        '0.0.0.0',
        '224.0.0.1',
        '255.255.255.255',
        '::1',
        'fe80::1'
      ];

      for (const ip of blockedIPs) {
        const device = {
          name: 'Test',
          type: 'router',
          ip_address: ip,
          username: 'admin',
          password: 'pass'
        };

        const { error } = deviceSchema.validate(device);
        expect(error).toBeDefined();
      }
    });

    test('should reject invalid IP formats', () => {
      const invalidIPs = [
        '256.168.1.1',
        '192.168.1',
        '192.168.1.1.1',
        'not-an-ip',
        '192.168.1.a'
      ];
      
      for (const ip of invalidIPs) {
        const device = {
          name: 'Test',
          type: 'router',
          ip_address: ip,
          username: 'admin',
          password: 'pass'
        };
        
        const { error } = deviceSchema.validate(device);
        expect(error).toBeDefined();
      }
    });
  });

  describe('port validation', () => {
    test('should accept valid port numbers', () => {
      const validPorts = [1, 22, 80, 443, 830, 8080, 65535];
      
      for (const port of validPorts) {
        const device = {
          name: 'Test',
          type: 'router',
          ip_address: '192.168.1.1',
          ssh_port: port,
          username: 'admin',
          password: 'pass'
        };
        
        const { error } = deviceSchema.validate(device);
        expect(error).toBeUndefined();
      }
    });

    test('should reject invalid port numbers', () => {
      const invalidPorts = [0, -1, 65536, 100000];
      
      for (const port of invalidPorts) {
        const device = {
          name: 'Test',
          type: 'router',
          ip_address: '192.168.1.1',
          ssh_port: port,
          username: 'admin',
          password: 'pass'
        };
        
        const { error } = deviceSchema.validate(device);
        expect(error).toBeDefined();
      }
    });
  });
});
