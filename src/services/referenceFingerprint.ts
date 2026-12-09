import { NativeModules } from 'react-native';

type FingerprintModule = {
  fingerprintReference: (reference: string) => Promise<ReferenceFingerprints>;
};

export type ReferenceFingerprints = {
  referenceHmac: string | null;
  legacyReferenceHash: string | null;
};

const fingerprintModule = NativeModules.KhisafeFingerprintModule as
  | FingerprintModule
  | undefined;

export async function fingerprintReference(reference: string): Promise<ReferenceFingerprints> {
  if (!fingerprintModule) {
    throw new Error('Secure reference fingerprinting is unavailable on this device');
  }
  return fingerprintModule.fingerprintReference(reference);
}
