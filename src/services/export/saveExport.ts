import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { NativeModules, Platform } from 'react-native';

type ExportModule = {
  saveDocument: (filename: string, mimeType: string, content: string) => Promise<boolean>;
};

export async function saveExport(
  filename: string,
  content: string,
  mimeType: string,
): Promise<boolean> {
  if (Platform.OS === 'android') {
    const module: ExportModule | undefined = (NativeModules.KhisafeExportModule ??
      NativeModules.KhisafeExportModule) as ExportModule | undefined;
    if (!module) throw new Error('Document export is unavailable. Rebuild the Android app.');
    return module.saveDocument(filename, mimeType, content);
  }

  const file = new File(Paths.cache, filename);
  try {
    file.write(content);
    if (!(await Sharing.isAvailableAsync()))
      throw new Error('Sharing is not available on this device');
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: `Share ${filename}` });
    return true;
  } finally {
    if (file.exists) file.delete();
  }
}
