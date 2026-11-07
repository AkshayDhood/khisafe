import { Text, View, useColorScheme } from 'react-native';
import { DARK, LIGHT, makeStyles } from '../../../styles/makeStyles';

export default function EmptyState({ title, body }: { title: string; body: string }) {
  const styles = makeStyles(useColorScheme() === 'dark' ? DARK : LIGHT);
  return (
    <View style={styles.emptyState}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
    </View>
  );
}
