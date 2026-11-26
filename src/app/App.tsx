import KhisafeApplication from './KhisafeApplication';

export default function App({ widgetAddScreen = false }: { widgetAddScreen?: boolean }) {
  return <KhisafeApplication widgetAddScreen={widgetAddScreen} />;
}
