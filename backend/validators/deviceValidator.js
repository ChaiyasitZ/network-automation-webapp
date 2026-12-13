import Joi from 'joi';
import { validateTargetDeviceIp } from '../utils/networkGuard.js';

function ssrfIpValidator(value, helpers) {
  const result = validateTargetDeviceIp(value);
  if (!result.allowed) {
    return helpers.message(result.reason);
  }
  return result.normalizedIp;
}

export const deviceSchema = Joi.object({
  name: Joi.string().required().max(255),
  type: Joi.string().valid('router', 'switch', 'nexus', 'ios-xe').required(),
  layer: Joi.string()
    .valid('layer-2', 'layer-3')
    .when('type', {
      is: 'switch',
      then: Joi.string().default('layer-2'),
      otherwise: Joi.forbidden(),
    }),
  ip_address: Joi.string().ip().custom(ssrfIpValidator, 'SSRF IP guard').required(),
  ssh_port: Joi.number().integer().min(1).max(65535).default(22),
  protocol: Joi.string().valid('ssh', 'restconf', 'netconf').default('ssh'),
  api_port: Joi.number().integer().min(1).max(65535).default(443),
  username: Joi.string().required().max(255),
  password: Joi.string().required().max(255),
  enable_password: Joi.string().allow('').max(255).optional(),
  allow_legacy_ssh: Joi.boolean().default(false),
  description: Joi.string().allow('').max(1000),
  location: Joi.string().allow('').max(255),
  model: Joi.string().allow('').max(255),
  status: Joi.string().valid('active', 'inactive', 'maintenance', 'error').default('active'),
}).options({ stripUnknown: true });

export const deviceUpdateSchema = Joi.object({
  name: Joi.string().max(255),
  type: Joi.string().valid('router', 'switch', 'nexus', 'ios-xe'),
  layer: Joi.string().valid('layer-2', 'layer-3').optional().allow('', null),
  ip_address: Joi.string().ip().custom(ssrfIpValidator, 'SSRF IP guard'),
  ssh_port: Joi.number().integer().min(1).max(65535),
  protocol: Joi.string().valid('ssh', 'restconf', 'netconf'),
  api_port: Joi.number().integer().min(1).max(65535),
  username: Joi.string().max(255),
  password: Joi.string().max(255).allow(''),
  enable_password: Joi.string().allow('').max(255).optional(),
  allow_legacy_ssh: Joi.boolean(),
  description: Joi.string().allow('').max(1000),
  location: Joi.string().allow('').max(255),
  model: Joi.string().allow('').max(255),
  status: Joi.string().valid('active', 'inactive', 'maintenance', 'error'),
}).options({ stripUnknown: true });

export default {
  deviceSchema,
  deviceUpdateSchema,
};
