export function categoryColorSwatchStyle(
  color: string,
  selected: boolean,
  accent: string,
  border: string,
): { backgroundColor: string; borderColor: string } {
  return {
    backgroundColor: color,
    borderColor: selected ? accent : border,
  };
}
