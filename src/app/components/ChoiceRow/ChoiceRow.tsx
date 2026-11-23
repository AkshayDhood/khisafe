import { ScrollView } from 'react-native';
import type { Choice } from '../../../shared/types/appTypes';
import { makeStyles } from '../../../shared/theme/makeStyles';
import Chip from '../../../shared/components/Chip/Chip';

export default function ChoiceRow({
  choices,
  selected,
  onSelect,
  styles,
  disabled = false,
}: {
  choices: Choice[];
  selected: string;
  onSelect: (value: string) => void;
  styles: ReturnType<typeof makeStyles>;
  disabled?: boolean;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.choiceRow}
    >
      {choices.map((choice) => (
        <Chip
          key={choice.value}
          label={choice.label}
          selected={selected === choice.value}
          disabled={disabled}
          onPress={() => onSelect(choice.value)}
          styles={styles}
        />
      ))}
    </ScrollView>
  );
}
