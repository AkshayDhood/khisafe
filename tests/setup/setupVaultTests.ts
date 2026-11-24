import { setVaultCipherDriver } from '../../src/core/vault/crypto/vaultCipher';
import { softwareVaultDriver } from '../mocks/softwareVaultCipher';

// Register test driver for all Jest unit and integration tests
setVaultCipherDriver(softwareVaultDriver);
