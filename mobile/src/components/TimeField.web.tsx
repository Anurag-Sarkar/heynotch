// Web: the browser's own picker (<input type="time"> or "datetime-local"), styled like the app's fields.
import { radius, sans, useTheme } from '../theme';

export type TimeFieldProps = {
  mode: 'time' | 'datetime';
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  label?: string;
  onSubmit?: () => void;
};

export function TimeField({ mode, value, onChange, label, onSubmit }: TimeFieldProps) {
  const { c, scheme } = useTheme();
  return (
    <input
      type={mode === 'time' ? 'time' : 'datetime-local'}
      value={value}
      aria-label={label ?? (mode === 'time' ? 'Time' : 'Date and time')}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onSubmit?.();
      }}
      style={{
        height: 44,
        boxSizing: 'border-box',
        width: '100%',
        padding: '0 12px',
        border: 'none',
        outline: 'none',
        borderRadius: radius.control,
        backgroundColor: c.surface2,
        color: c.ink,
        fontFamily: sans,
        fontSize: 16,
        colorScheme: scheme,
      }}
    />
  );
}
