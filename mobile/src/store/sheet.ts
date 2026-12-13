// The small action sheet (long-press a row on the phone, or its ⋯ button on the web). One host draws it
// (components/Sheet.tsx, mounted in MainScreen); anything can open it.
import type { IconName } from '../components/Icon';
import { createStore, useStore } from './store';

export type SheetAction = {
  label: string;
  icon?: IconName;
  destructive?: boolean;
  disabled?: boolean;
  onPress: () => void;
};

export type ActionSheetSpec = { title?: string; message?: string; actions: SheetAction[] };

export const actionSheet = createStore<ActionSheetSpec | null>(null);
export const useActionSheet = () => useStore(actionSheet);

export function openActions(spec: ActionSheetSpec) {
  if (spec.actions.length) actionSheet.set(spec);
}

export function closeActions() {
  actionSheet.set(null);
}
