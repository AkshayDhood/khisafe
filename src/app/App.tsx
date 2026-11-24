import { AppProviders } from '../providers/AppProviders';
import KhisafeApplication from './KhisafeApplication';

export default function App({ widgetAddScreen = false }: { widgetAddScreen?: boolean }) {
  return (
    <AppProviders>
      <KhisafeApplication widgetAddScreen={widgetAddScreen} />
    </AppProviders>
  );
}
