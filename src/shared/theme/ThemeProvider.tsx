import * as SecureStore from 'expo-secure-store';
import * as SplashScreen from 'expo-splash-screen';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { Pressable, Text, useColorScheme, View } from 'react-native';
import { getDatabase } from '../../core/database/connection/expoClient';
import type { DbClient } from '../../core/database/connection/adapter';
import { getAppSettings } from '../../core/database/repositories/settings';
import type { ThemeMode } from '../types/domain';
import { DARK, LIGHT } from './makeStyles';

const THEME_KEY = 'khisafe_theme_mode';
const PENDING = 'pending';

void SplashScreen.preventAutoHideAsync().catch((cause: unknown) => {
  console.error('[khisafe-theme] could not retain splash screen', cause);
});

type ThemeContextValue = {
  themeMode: ThemeMode;
  colors: typeof LIGHT;
  isDark: boolean;
  updateTheme: (
    action: (db: DbClient) => Promise<void>,
    optimisticMode?: ThemeMode,
  ) => Promise<void>;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isThemeMode(value: string | null): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeMode, setThemeMode] = useState<ThemeMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const updating = useRef(false);
  const systemScheme = useColorScheme();

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const stored = await SecureStore.getItemAsync(THEME_KEY);
        let mode: ThemeMode;
        if (isThemeMode(stored)) {
          mode = stored;
        } else if (stored === null || stored === PENDING) {
          mode = (await getAppSettings(await getDatabase())).themeMode;
          await SecureStore.setItemAsync(THEME_KEY, mode);
        } else {
          throw new Error('The saved theme preference is invalid.');
        }
        if (active) {
          setThemeMode(mode);
          setError(null);
        }
      } catch (cause) {
        if (active) {
          setError(cause instanceof Error ? cause.message : 'Could not load your theme.');
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (themeMode === null && error === null) return;
    void SplashScreen.hideAsync().catch((cause: unknown) => {
      console.error('[khisafe-theme] could not hide splash screen', cause);
    });
  }, [themeMode, error]);

  const updateTheme = useCallback(
    async (action: (db: DbClient) => Promise<void>, optimisticMode?: ThemeMode) => {
      if (updating.current) throw new Error('A theme update is already in progress.');
      updating.current = true;
      const previousMode = themeMode;
      let markedPending = false;
      if (optimisticMode) setThemeMode(optimisticMode);
      try {
        // An interrupted database update must be reconciled before the next UI render.
        await SecureStore.setItemAsync(THEME_KEY, PENDING);
        markedPending = true;
        const db = await getDatabase();
        await action(db);
        const mode = (await getAppSettings(db)).themeMode;
        setThemeMode(mode);
        await SecureStore.setItemAsync(THEME_KEY, mode);
      } catch (cause) {
        if (!markedPending) {
          setThemeMode(previousMode);
        } else {
          try {
            setThemeMode((await getAppSettings(await getDatabase())).themeMode);
          } catch (recoveryCause) {
            console.error('[khisafe-theme] could not recover theme after update', recoveryCause);
          }
        }
        throw cause;
      } finally {
        updating.current = false;
      }
    },
    [themeMode],
  );

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemScheme === 'dark');
  const colors = isDark ? DARK : LIGHT;
  const resolvedMode = themeMode ?? 'system';
  const contextValue = useMemo(
    () => ({
      themeMode: resolvedMode,
      colors,
      isDark,
      updateTheme,
    }),
    [resolvedMode, colors, isDark, updateTheme],
  );

  if (themeMode === null) {
    if (!error) return null;
    return (
      <View style={{ flex: 1, backgroundColor: '#101B35', justifyContent: 'center', padding: 28 }}>
        <Text style={{ color: '#FFFFFF', textAlign: 'center' }}>{error}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setAttempt((currentAttempt) => currentAttempt + 1);
          }}
          style={{ alignSelf: 'center', padding: 16 }}
        >
          <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  return <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('ThemeProvider is missing.');
  return theme;
}
