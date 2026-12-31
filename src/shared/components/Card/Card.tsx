import { type StyleProp, View, type ViewStyle } from 'react-native';
import { makeStyles } from '../../theme/makeStyles';

export default function Card({
  children,
  styles,
  style,
}: {
  children: React.ReactNode;
  styles: ReturnType<typeof makeStyles>;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.card, style]}>{children}</View>;
}
