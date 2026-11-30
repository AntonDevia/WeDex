import type { Response, WorkerRequest } from "./types";
export async function request<T>(message: WorkerRequest): Promise<T> {
  const result: Response<T> | undefined =
    await chrome.runtime.sendMessage(message);
  if (!result)
    throw new Error(
      "Фоновый процесс недоступен. Обновите расширение и страницу.",
    );
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
