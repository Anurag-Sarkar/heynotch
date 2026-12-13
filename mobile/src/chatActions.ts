// What you can do with a whole conversation, from the chat list or inside it: continue it in Claude Code on a
// computer (pick which, when there are several), or delete it.
import { connection } from './connection';
import { deleteConversation, handoff } from './controls';
import { confirm } from './native/confirm';
import { openActions } from './store/sheet';

export function continueInClaudeCode(id: string) {
  const comps = connection.snapshot.computers;
  if (comps.length > 1) {
    openActions({
      title: 'Continue on which computer?',
      message: 'Claude Code carries this conversation on there and tells you when it’s done.',
      actions: comps.map((c) => ({ label: c.label || c.name, icon: 'laptop', onPress: () => handoff(id, c.name) })),
    });
    return;
  }
  // one computer: go; none: the server says where it can (or can't) go
  handoff(id, comps[0]?.name);
}

/** Asks first. True if it was deleted. */
export async function confirmDeleteConversation(id: string, title: string): Promise<boolean> {
  const ok = await confirm(
    'Delete this conversation?',
    `“${title}” and everything said in it will be removed from Notch. This can’t be undone.`,
    'Delete',
  );
  return ok && deleteConversation(id);
}
