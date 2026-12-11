import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import HttpStatusCodes from '../../enums/HttpStatusCodes.js';

// Mock dependencies before imports
const originalEnv = process.env;

const VALID_TENANT_ID = '550e8400-e29b-41d4-a716-446655440000';

const buildTenant = () => ({
  id: VALID_TENANT_ID,
  name: 'test-tenant',
  shopify: {
    apiKey: {
      encryptedData: 'encrypted-data',
      iv: 'iv-value',
      authTag: 'auth-tag',
      hash: 'hashed-api-key',
    },
  },
});

let mockTenant = buildTenant();

// AuthMiddleware uses the Postgres Tenant model, whose finders resolve to plain objects.
const mockTenantModel = {
  findById: jest.fn(),
  findOne: jest.fn(),
};

const mockLogger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };

const mockCryptoHelper = {
  hashKey: jest.fn(),
  decrypt: jest.fn(),
  createShopifyWebhookHmac: jest.fn(),
};

const mockShopifyGqlAPI = {
  getAccessToken: jest.fn(),
};

const mockShopifyGqlAPIClass = jest.fn().mockImplementation(() => mockShopifyGqlAPI);

const mockCoreController = {
  response: jest.fn(),
  throws: jest.fn((message) => {
    throw new Error(message);
  }),
};

const mockCoreControllerClass = jest.fn().mockImplementation(() => mockCoreController);

const mockIsAxiosError = jest.fn();

// Prisma client is generated as CommonJS; under ESM jest (package "type": "module") it
// cannot be loaded, so stub the builder in case anything imports it transitively.
await jest.unstable_mockModule('../../builders/database/prismaBuilder.js', () => ({
  default: {},
}));

await jest.unstable_mockModule('../../models/db/postgres/Tenant.js', () => ({
  default: mockTenantModel,
}));

await jest.unstable_mockModule('../../helpers/LogHelper.js', () => ({
  default: jest.fn().mockImplementation(() => mockLogger),
}));

await jest.unstable_mockModule('../../helpers/CryptoHelper.js', () => ({
  default: mockCryptoHelper,
}));

await jest.unstable_mockModule('../../apis/ShopifyGqlAPI.js', () => ({
  default: mockShopifyGqlAPIClass,
}));

await jest.unstable_mockModule('../../core/CoreControler.js', () => ({
  default: mockCoreControllerClass,
}));

await jest.unstable_mockModule('axios', () => ({
  isAxiosError: mockIsAxiosError,
}));

const { default: AuthMiddleware } = await import('../../middlewares/AuthMiddleware.js');

describe('AuthMiddleware', () => {
  let mockReq;
  let mockRes;
  let mockNext;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      ADMIN_API_KEY: 'hashed-admin-key',
    };
    delete process.env.ADMIN_UI_SECRET;

    mockReq = {
      headers: {},
      get: jest.fn(),
      rawBody: 'test-body',
    };
    mockRes = {};
    mockNext = jest.fn();
    jest.clearAllMocks();
    mockTenant = buildTenant();
    mockTenantModel.findById.mockResolvedValue(mockTenant);
    mockTenantModel.findOne.mockResolvedValue(mockTenant);
    mockCryptoHelper.hashKey.mockReturnValue('hashed-key');
    mockCryptoHelper.decrypt.mockReturnValue('decrypted-api-key');
  });

  afterEach(() => {
    jest.clearAllMocks();
    process.env = originalEnv;
  });

  describe('isAdmin', () => {
    it('should call next when admin API key is valid', async () => {
      mockReq.headers['x-admin-api-key'] = 'admin-key';
      mockCryptoHelper.hashKey.mockReturnValue('hashed-admin-key');

      await AuthMiddleware.isAdmin(mockReq, mockRes, mockNext);

      expect(mockCryptoHelper.hashKey).toHaveBeenCalledWith('admin-key');
      expect(mockNext).toHaveBeenCalled();
    });

    it('should return UNAUTHORIZED when admin API key is invalid', async () => {
      mockReq.headers['x-admin-api-key'] = 'invalid-key';
      mockCryptoHelper.hashKey.mockReturnValue('wrong-hash');

      await AuthMiddleware.isAdmin(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.UNAUTHORIZED,
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return UNAUTHORIZED when admin API key is missing', async () => {
      await AuthMiddleware.isAdmin(mockReq, mockRes, mockNext);

      expect(mockCryptoHelper.hashKey).toHaveBeenCalledWith('');
      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.UNAUTHORIZED,
      });
      expect(mockNext).not.toHaveBeenCalled();
    });
  });

  describe('isShopifyAuthenticated', () => {
    it('should authenticate and set tenant when API key is valid', async () => {
      mockReq.headers['x-api-key'] = 'api-key';
      mockCryptoHelper.hashKey.mockReturnValue('hashed-api-key');

      await AuthMiddleware.isShopifyAuthenticated(mockReq, mockRes, mockNext);

      expect(mockCryptoHelper.hashKey).toHaveBeenCalledWith('api-key');
      expect(mockTenantModel.findOne).toHaveBeenCalledWith({
        'shopify.apiKey.hash': 'hashed-api-key',
      });
      expect(mockCryptoHelper.decrypt).toHaveBeenCalledWith(mockTenant.shopify.apiKey);
      expect(mockReq.tenant).toBeDefined();
      expect(mockReq.tenant.shopify.decryptedApiKey).toBe('decrypted-api-key');
      expect(mockNext).toHaveBeenCalled();
    });

    it('should return UNAUTHORIZED when tenant is not found', async () => {
      mockReq.headers['x-api-key'] = 'api-key';
      mockCryptoHelper.hashKey.mockReturnValue('hashed-api-key');
      mockTenantModel.findOne.mockResolvedValue(null);

      await AuthMiddleware.isShopifyAuthenticated(mockReq, mockRes, mockNext);

      expect(mockTenantModel.findOne).toHaveBeenCalledWith({
        'shopify.apiKey.hash': 'hashed-api-key',
      });
      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.UNAUTHORIZED,
        info: 'Unauthorized access',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return UNAUTHORIZED when API key is missing', async () => {
      await AuthMiddleware.isShopifyAuthenticated(mockReq, mockRes, mockNext);

      expect(mockCryptoHelper.hashKey).not.toHaveBeenCalled();
      expect(mockTenantModel.findOne).not.toHaveBeenCalled();
      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.UNAUTHORIZED,
        info: 'Unauthorized access',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });
  });

  describe('validateIdToken', () => {
    it('should validate id token and set tenant and access token', async () => {
      const tenantId = VALID_TENANT_ID;
      const idToken = 'test-id-token';
      const accessToken = 'test-access-token';

      mockReq.headers['x-api-key'] = idToken;
      mockReq.headers['x-tenant-id'] = tenantId;
      mockShopifyGqlAPI.getAccessToken.mockResolvedValue(accessToken);

      await AuthMiddleware.validateIdToken(mockReq, mockRes, mockNext);

      expect(mockTenantModel.findById).toHaveBeenCalledWith(tenantId);
      expect(mockShopifyGqlAPIClass).toHaveBeenCalledWith(mockTenant);
      expect(mockShopifyGqlAPI.getAccessToken).toHaveBeenCalledWith(mockTenant.name, idToken);
      expect(mockReq.tenant).toBe(mockTenant);
      expect(mockReq.shopify.access_token).toBe(accessToken);
      expect(mockReq.tenant.shopify.decryptedApiKey).toBe('decrypted-api-key');
      expect(mockNext).toHaveBeenCalled();
    });

    it('should return BAD_REQUEST when tenant ID is missing', async () => {
      mockReq.headers['x-api-key'] = 'id-token';

      await AuthMiddleware.validateIdToken(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.BAD_REQUEST,
        info: "'x-tenant-id' header is required.",
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return BAD_REQUEST when tenant ID is invalid', async () => {
      mockReq.headers['x-api-key'] = 'id-token';
      mockReq.headers['x-tenant-id'] = 'invalid-id';

      await AuthMiddleware.validateIdToken(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.BAD_REQUEST,
        info: 'Invalid UUID format.',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return UNAUTHORIZED when id token is missing', async () => {
      const tenantId = VALID_TENANT_ID;
      mockReq.headers['x-tenant-id'] = tenantId;

      await AuthMiddleware.validateIdToken(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.UNAUTHORIZED,
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return NOT_FOUND when tenant is not found', async () => {
      const tenantId = VALID_TENANT_ID;
      mockReq.headers['x-api-key'] = 'id-token';
      mockReq.headers['x-tenant-id'] = tenantId;

      mockTenantModel.findById.mockResolvedValue(null);

      await AuthMiddleware.validateIdToken(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.NOT_FOUND,
        info: 'Tenant not found.',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should handle axios errors from getAccessToken', async () => {
      const tenantId = VALID_TENANT_ID;
      const idToken = 'test-id-token';
      const axiosError = {
        status: 401,
        message: 'Unauthorized',
      };

      mockReq.headers['x-api-key'] = idToken;
      mockReq.headers['x-tenant-id'] = tenantId;
      mockShopifyGqlAPI.getAccessToken.mockRejectedValue(axiosError);
      mockIsAxiosError.mockReturnValue(true);

      await AuthMiddleware.validateIdToken(mockReq, mockRes, mockNext);

      expect(mockIsAxiosError).toHaveBeenCalledWith(axiosError);
      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: { code: 401, message: 'Unauthorized' },
      });
      expect(mockNext).not.toHaveBeenCalled();
    });
  });

  describe('isShopifyHmacValid', () => {
    it('should call next when HMAC is valid', () => {
      const hmacHeader = 'valid-hmac';
      mockReq.get.mockReturnValue(hmacHeader);
      mockCryptoHelper.createShopifyWebhookHmac.mockReturnValue(hmacHeader);

      AuthMiddleware.isShopifyHmacValid(mockReq, mockRes, mockNext);

      expect(mockReq.get).toHaveBeenCalledWith('x-shopify-hmac-sha256');
      expect(mockCryptoHelper.createShopifyWebhookHmac).toHaveBeenCalledWith('test-body');
      expect(mockNext).toHaveBeenCalled();
    });

    it('should return NOT_AUTHENTICATED when HMAC header is missing', () => {
      mockReq.get.mockReturnValue(null);

      AuthMiddleware.isShopifyHmacValid(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.NOT_AUTHENTICATED,
        info: 'Missing HMAC header.',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return NOT_AUTHENTICATED when raw body is missing', () => {
      const hmacHeader = 'valid-hmac';
      mockReq.get.mockReturnValue(hmacHeader);
      mockReq.rawBody = null;

      AuthMiddleware.isShopifyHmacValid(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.NOT_AUTHENTICATED,
        info: 'Raw body not available for HMAC validation.',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should return NOT_AUTHENTICATED when HMAC is invalid', () => {
      const hmacHeader = 'valid-hmac';
      const generatedHmac = 'different-hmac';
      mockReq.get.mockReturnValue(hmacHeader);
      mockCryptoHelper.createShopifyWebhookHmac.mockReturnValue(generatedHmac);

      AuthMiddleware.isShopifyHmacValid(mockReq, mockRes, mockNext);

      expect(mockCoreController.response).toHaveBeenCalledWith(mockRes, {
        status: HttpStatusCodes.NOT_AUTHENTICATED,
        info: 'Invalid HMAC.',
      });
      expect(mockNext).not.toHaveBeenCalled();
    });
  });
});

