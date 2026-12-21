export interface ItemIssue {
  index: number;
  field: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly issues?: ItemIssue[],
  ) {
    super(code);
  }
}

/** Same-origin JSON call to the admin API; throws ApiError on any non-2xx answer. */
export async function api<T = { ok: true }>(method: string, path: string, body?: unknown, raw?: { data: Blob; type: string }): Promise<T> {
  const headers: Record<string, string> = {};
  let payload: BodyInit | undefined;
  if (raw) {
    headers['Content-Type'] = raw.type;
    payload = raw.data;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(`/api/admin${path}`, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'offline');
  }
  let json = null as { error?: string; issues?: ItemIssue[] } | null;
  try {
    json = (await res.json()) as typeof json;
  } catch {
    /* empty or not JSON */
  }
  if (!res.ok) throw new ApiError(res.status, json?.error ?? 'server_error', json?.issues);
  return json as T;
}

export function errorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Что-то пошло не так.';
  switch (err.code) {
    case 'offline':
      return 'Нет связи с сервером.';
    case 'too_large':
      return 'Файл слишком большой (не больше 3 МБ).';
    case 'bad_image':
      return 'Это не картинка PNG, JPEG или WebP.';
    case 'too_many':
      return 'Уже 30 картинок, удалите лишние.';
    case 'bad_content_type':
      return 'Нужен файл PNG, JPEG или WebP.';
    case 'bad_origin':
      return 'Запрос отклонён: откройте админку по основному адресу сайта.';
    case 'storage_failed':
      return 'Не удалось сохранить: база данных недоступна. Попробуйте ещё раз.';
    case 'no_storage':
      return 'На сервере нет папки для данных.';
    case 'rate_limited':
      return 'Слишком много попыток. Подождите 15 минут.';
    case 'bad_password':
      return 'Неверный пароль.';
    default:
      return 'Ошибка на сервере. Попробуйте ещё раз.';
  }
}
