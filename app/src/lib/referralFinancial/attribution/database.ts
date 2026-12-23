import "server-only";

import { attributionPostgres } from "./postgres";

export async function attributionCommand<T>(action: string, input: Record<string, unknown>): Promise<T> {
  return attributionPostgres().command<T>(action, input);
}
