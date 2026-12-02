import Joi from 'joi';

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
  ip_address: Joi.string().ip().required(),
  ssh_port: Joi.number().integer().min(1).max(65535).default(22),
  username: Joi.string().required().max(255),
  password: Joi.string().required().max(255),
  enable_password: Joi.string().allow('').max(255).optional(),
  description: Joi.string().allow('').max(1000),
  location: Joi.string().allow('').max(255),
  model: Joi.string().allow('').max(255),
  status: Joi.string().valid('active', 'inactive', 'maintenance', 'error').default('active'),
}).options({ stripUnknown: true });

export const deviceUpdateSchema = Joi.object({
  name: Joi.string().max(255),
  type: Joi.string().valid('router', 'switch', 'nexus', 'ios-xe'),
  layer: Joi.string().valid('layer-2', 'layer-3').optional().allow('', null),
  ip_address: Joi.string().ip(),
  ssh_port: Joi.number().integer().min(1).max(65535),
  username: Joi.string().max(255),
  password: Joi.string().max(255).allow(''),
  enable_password: Joi.string().allow('').max(255).optional(),
  description: Joi.string().allow('').max(1000),
  location: Joi.string().allow('').max(255),
  model: Joi.string().allow('').max(255),
  status: Joi.string().valid('active', 'inactive', 'maintenance', 'error'),
}).options({ stripUnknown: true });

export default {
  deviceSchema,
  deviceUpdateSchema,
};
