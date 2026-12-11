import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import HttpStatusCodes from '../../enums/HttpStatusCodes.js';

// Mock dependencies before imports
const VALID_TENANT_ID = '550e8400-e29b-41d4-a716-446655440000';

const buildTenant = () => ({
  id: VALID_TENANT_ID,
  name: 'test-tenant',
  shopify: {
    apiKey: {
      encryptedData: 'encrypted-data',
      iv: 'iv-value',
      authTag: 'auth-tag',
    },
  },
  nebim: {
    password: {
      encryptedData: 'encrypted-password',
      iv: 'iv-value',
      authTag: 'auth-tag',
    },
  },
});

let mockTenant = buildTenant();

// ConfigMiddleware uses the Postgres Tenant model, whose findById resolves to a plain object.
const mockTenantModel = {
  findById: jest.fn(),
};

const mockCryptoHelper = {
  decrypt: jest.fn(),
};

const mockCoreController = {
  response: jest.fn(),
};

const mockCoreControllerClass = jest.fn().mockImplementation(() => mockCoreController);

// Prisma client is generated as CommonJS; under ESM jest (package "type": "module") it
// cannot be loaded, so stub the builder in case anything imports it transitively.
await jest.unstable_mockModule('../../builders/database/prismaBuilder.js', () => ({
  default: {},
}));

await jest.unstable_mockModule('../../models/db/postgres/Tenant.js', () => ({
  default: mockTenantModel,
}));

await jest.unstable_mockModule('../../helpers/CryptoHelper.js', () => ({
  default: mockCryptoHelper,
}));

await jest.unstable_mockModule('../../core/CoreControler.js', () => ({
  default: mockCoreControllerClass,
}));

const { default: ConfigMiddleware } = await import('../../middlewares/ConfigMiddleware.js');

describe('ConfigMiddleware', () => {
  let mockReq;
  let mockRes;
  let mockNext;

  beforeEach(() => {
    mockReq = {
      headers: {},
      get: jest.fn(),
    };
    mockRes = {};
    mockNext = jest.fn();
    jest.clearAllMocks();
    mockTenant = buildTenant();
    mockTenantModel.findById.mockResolvedValue(mockTenant);
    mockCryptoHelper.decrypt.mockReturnValue('decrypted-api-key');
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('setConfigViaTenantId', () => {
    it('should set tenant config when valid tenant ID is provided', async () => {
      const tenantId = VALID_TENANT_ID;
      mockReq.headers['x-tenant-id'] = tenantId;

      await ConfigMiddleware.setConfigViaTenantId(mockReq, mockRes, mockNext);

      expect(mockTenantModel.findById).toHaveBeenCalledWith(tenantId);
      expect(mockCryptoHelper.decrypt).toHaveBeenCalledWith(mockTenant.shopify.apiKey);
      expect(mockReq.tenant).toBeDefined();
      expect(mockReq.tenant.shopify.decryptedApiKey).toBe('decrypted-api-key');
      expect(mockReq.tenant.shopify.decyrptedApiKey).toBe('decrypted-api-key');
      expect(mockNext).toHaveBeenCalled();
    });

    it('should use req.get when header is not in headers object', async () => {
      const tenantId = VALID_TENANT_ID;
      mockReq.get.mockReturnValue(tenantId);

      await ConfigMiddleware.setConfigViaTenantId(mockReq, mockRes, mockNext);

      expect(mockReq.get).toHaveBeenCalledWith('x-tenant-id');
      expect(mockTenantModel.findById).toHaveBeenCalledWith(tenantId);
      expect(mockNext).toHaveBeenCalled();
    });

    it('should return BAD_REQUEST when tenant ID is missing', async () => {
      await ConfigMiddleware.setConfigViaTenantId(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.BAD_REQUEST,
        info: "'x-tenant-id' header is required.",
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return BAD_REQUEST when tenant ID is not a valid UUID', async () => {
      mockReq.headers['x-tenant-id'] = 'invalid-id';

      await ConfigMiddleware.setConfigViaTenantId(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.BAD_REQUEST,
        info: 'Invalid UUID format.',
      });
      expect(mockTenantModel.findById).not.toHaveBeenCalled();
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return NOT_FOUND when tenant is not found', async () => {
      const tenantId = VALID_TENANT_ID;
      mockReq.headers['x-tenant-id'] = tenantId;

      mockTenantModel.findById.mockResolvedValue(null);

      await ConfigMiddleware.setConfigViaTenantId(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.NOT_FOUND,
        info: 'Tenant not found.',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should not decrypt when tenant has no shopify apiKey yet', async () => {
      const tenantId = VALID_TENANT_ID;
      mockReq.headers['x-tenant-id'] = tenantId;
      mockTenantModel.findById.mockResolvedValue({ ...mockTenant, shopify: {} });

      await ConfigMiddleware.setConfigViaTenantId(mockReq, mockRes, mockNext);

      expect(mockCryptoHelper.decrypt).not.toHaveBeenCalled();
      expect(mockReq.tenant).toBeDefined();
      expect(mockReq.tenant.shopify.decryptedApiKey).toBeUndefined();
      expect(mockNext).toHaveBeenCalled();
    });
  });
});

