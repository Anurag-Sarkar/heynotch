// Typing a time on the phone: a plain field that takes "18:30", "9am", "tomorrow 9" or "2026-12-14 09:00".
// (The web uses the browser's own date and time picker: TimeField.web.tsx.)
import { Field } from './Card';

export type TimeFieldProps = {
  mode: 'time' | 'datetime';
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  label?: string;
  onSubmit?: () => void;
};

export function TimeField({ mode, value, onChange, placeholder, label, onSubmit }: TimeFieldProps) {
  return (
    <Field
      value={value}
      onChangeText={onChange}
      placeholder={placeholder ?? (mode === 'time' ? '09:30' : 'A time, like 18:30 or tomorrow 9')}
      accessibilityLabel={label ?? (mode === 'time' ? 'Time' : 'Date and time')}
      autoCorrect={false}
      autoCapitalize="none"
      keyboardType={mode === 'time' ? 'numbers-and-punctuation' : 'default'}
      returnKeyType="done"
      onSubmitEditing={onSubmit}
    />
  );
}
