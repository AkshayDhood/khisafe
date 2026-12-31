import { memo } from 'react';
import { View, type ViewStyle } from 'react-native';

type Props = {
  ratio: number;
  trackColor: string;
  fillColor: string;
  height?: number;
  style?: ViewStyle;
};

function ProgressBar({ ratio, trackColor, fillColor, height = 7, style }: Props) {
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const radius = height / 2;
  return (
    <View
      style={[
        {
          height,
          borderRadius: radius,
          overflow: 'hidden',
          backgroundColor: trackColor,
        },
        style,
      ]}
    >
      <View
        style={{
          height: '100%',
          width: `${clamped > 0 ? Math.max(2.5, clamped * 100) : 0}%`,
          borderRadius: radius,
          backgroundColor: fillColor,
        }}
      />
    </View>
  );
}

export default memo(ProgressBar);
