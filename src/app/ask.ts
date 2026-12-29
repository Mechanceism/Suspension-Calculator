/**
 * Round 38, step 4: the app's own questions, in place of the browser's boxes. One at a time (a second waits for the
 * first); AskDialog shows it in the window being worked in.
 */
import { create } from 'zustand';

export interface Question {
  title: string;
  /** What it means, under the title. */
  text?: string;
  yes: string;
  no: string;
  /** Something is lost by a yes: its button is red. */
  danger?: boolean;
  /** Asks for a text: what the box starts with. */
  value?: string;
}
type Open = Question & { answer: (a: string | null) => void };

export const useAsk = create<{ list: Open[] }>(() => ({ list: [] }));

const put = (q: Question) => new Promise<string | null>((answer) => { useAsk.setState((s) => ({ list: [...s.list, { ...q, answer }] })); });

/** Yes or no. */
export async function ask(title: string, o: Partial<Omit<Question, 'title' | 'value'>> = {}): Promise<boolean> {
  return (await put({ title, yes: 'OK', no: 'Cancel', ...o })) !== null;
}
/** A text, or null (cancelled, or left empty). */
export async function askText(title: string, value: string, o: Partial<Omit<Question, 'title' | 'value'>> = {}): Promise<string | null> {
  return (await put({ title, yes: 'OK', no: 'Cancel', ...o, value }))?.trim() || null;
}
/** The question showing is answered: null = no. */
export function answerAsk(a: string | null): void {
  const [q, ...list] = useAsk.getState().list;
  if (!q) return;
  useAsk.setState({ list });
  q.answer(a);
}
