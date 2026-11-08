import { View } from 'react-native';
import { makeStyles } from '../../../styles/makeStyles';

export default function Card({
  children,
  styles,
}: {
  children: React.ReactNode;
  styles: ReturnType<typeof makeStyles>;
}) {
  return <View style={styles.card}>{children}</View>;
}
