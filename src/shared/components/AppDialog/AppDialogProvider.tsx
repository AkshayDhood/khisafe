import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Alert, type AlertButton } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import AppDialog, {
  type AppDialogAction,
  type AppDialogActionVariant,
  type AppDialogVariant,
} from './AppDialog';

export type AppDialogOptions = {
  variant?: AppDialogVariant;
  title?: string;
  message?: string;
  children?: ReactNode;
  actions?: AppDialogAction[];
  dismissible?: boolean;
  onDismiss?: () => void;
};

type AppDialogContextValue = {
  showDialog: (options: AppDialogOptions) => void;
  showAlert: (
    title: string,
    message?: string,
    buttons?: AlertButton[],
    options?: {
      variant?: AppDialogVariant;
      dismissible?: boolean;
      onDismiss?: () => void;
    },
  ) => void;
  dismissDialog: () => void;
};

const AppDialogContext = createContext<AppDialogContextValue | null>(null);

let activeController: AppDialogContextValue | null = null;

function mapAlertButtonStyle(style?: AlertButton['style']): AppDialogActionVariant {
  if (style === 'cancel') return 'cancel';
  if (style === 'destructive') return 'destructive';
  return 'primary';
}

function inferVariant(title: string, buttons?: AlertButton[]): AppDialogVariant {
  if (buttons?.some((button) => button.style === 'destructive')) return 'destructive';
  const lower = title.toLowerCase();
  if (
    lower.includes('failed') ||
    lower.includes('error') ||
    lower.includes('cannot') ||
    lower.includes('could not') ||
    lower.includes('unable')
  ) {
    return 'error';
  }
  if (lower.includes('warning') || lower.includes('partially') || lower.includes('required')) {
    return 'warning';
  }
  if (lower.includes('complete') || lower.includes('saved') || lower.includes('success')) {
    return 'success';
  }
  if (buttons && buttons.length > 1) return 'confirm';
  return 'info';
}

function toDialogOptionsFromAlert(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: {
    variant?: AppDialogVariant;
    dismissible?: boolean;
    onDismiss?: () => void;
  },
): AppDialogOptions {
  const mappedActions: AppDialogAction[] =
    buttons && buttons.length > 0
      ? buttons.map((button) => ({
          label: button.text ?? 'OK',
          variant: mapAlertButtonStyle(button.style),
          onPress: button.onPress
            ? () => {
                button.onPress?.();
              }
            : undefined,
        }))
      : [{ label: 'OK', variant: 'primary' }];

  return {
    title,
    message,
    variant: options?.variant ?? inferVariant(title, buttons),
    actions: mappedActions,
    dismissible: options?.dismissible ?? true,
    onDismiss: options?.onDismiss,
  };
}

/**
 * Imperative helper that displays the shared theme-aware dialog whenever
 * AppDialogProvider is mounted. Falls back to native Alert.alert only if
 * invoked outside the provider tree (for example, in isolated tests).
 */
export function showAppAlert(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: {
    variant?: AppDialogVariant;
    dismissible?: boolean;
    onDismiss?: () => void;
  },
): void {
  if (activeController) {
    activeController.showAlert(title, message, buttons, options);
    return;
  }
  Alert.alert(title, message, buttons, {
    cancelable: options?.dismissible ?? true,
    onDismiss: options?.onDismiss,
  });
}

export function showAppDialog(options: AppDialogOptions): void {
  if (activeController) {
    activeController.showDialog(options);
    return;
  }
  const buttons: AlertButton[] | undefined = options.actions?.map((action) => ({
    text: action.label,
    style:
      action.variant === 'cancel'
        ? 'cancel'
        : action.variant === 'destructive'
          ? 'destructive'
          : 'default',
    onPress: () => {
      void action.onPress?.();
    },
  }));
  Alert.alert(options.title ?? '', options.message, buttons, {
    cancelable: options.dismissible ?? true,
    onDismiss: options.onDismiss,
  });
}

export function AppDialogProvider({ children }: { children: ReactNode }) {
  const { colors, isDark } = useTheme();
  const [dialog, setDialog] = useState<AppDialogOptions | null>(null);
  const currentDialogRef = useRef<AppDialogOptions | null>(null);
  const actionHandledRef = useRef(false);

  const showDialog = useCallback((options: AppDialogOptions) => {
    actionHandledRef.current = false;
    currentDialogRef.current = options;
    setDialog(options);
  }, []);

  const showAlert = useCallback(
    (
      title: string,
      message?: string,
      buttons?: AlertButton[],
      options?: {
        variant?: AppDialogVariant;
        dismissible?: boolean;
        onDismiss?: () => void;
      },
    ) => {
      showDialog(toDialogOptionsFromAlert(title, message, buttons, options));
    },
    [showDialog],
  );

  const dismissDialog = useCallback(() => {
    const active = currentDialogRef.current;
    if (!active || actionHandledRef.current) return;
    actionHandledRef.current = true;
    currentDialogRef.current = null;
    setDialog(null);
    active.onDismiss?.();
  }, []);

  const handleActionPress = useCallback((action: AppDialogAction) => {
    if (actionHandledRef.current) return;
    actionHandledRef.current = true;
    currentDialogRef.current = null;
    setDialog(null);
    void action.onPress?.();
  }, []);

  const contextValue = useMemo<AppDialogContextValue>(
    () => ({ showDialog, showAlert, dismissDialog }),
    [showDialog, showAlert, dismissDialog],
  );

  useEffect(() => {
    activeController = contextValue;
    return () => {
      if (activeController === contextValue) {
        activeController = null;
      }
    };
  }, [contextValue]);

  return (
    <AppDialogContext.Provider value={contextValue}>
      {children}
      <AppDialog
        visible={dialog !== null}
        variant={dialog?.variant}
        title={dialog?.title}
        message={dialog?.message}
        actions={dialog?.actions}
        dismissible={dialog?.dismissible}
        colors={colors}
        isDark={isDark}
        onRequestClose={dismissDialog}
        onActionPress={handleActionPress}
      >
        {dialog?.children}
      </AppDialog>
    </AppDialogContext.Provider>
  );
}

export function useAppDialog(): AppDialogContextValue {
  const context = useContext(AppDialogContext);
  if (!context) {
    throw new Error('AppDialogProvider is missing.');
  }
  return context;
}
