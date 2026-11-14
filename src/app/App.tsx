import { AppProviders } from '../providers/AppProviders';
import PaisaApplication from './PaisaApplication';

export default function App({ widgetAddScreen = false }: { widgetAddScreen?: boolean }) {
  return (
    <AppProviders>
      <PaisaApplication widgetAddScreen={widgetAddScreen} />
    </AppProviders>
  );
}
