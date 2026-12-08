export class ApiError extends Error {
  constructor(message: string, public readonly validation: {loc: (string | number)[]; msg: string}[] = [],
              public readonly code?: string) {
    super(message);
  }
}

export async function api(path: string, options?: RequestInit) {
  let response: Response;
  try {
    response = await fetch('/api/v1/' + path, options);
  } catch (error) {
    if (options?.signal?.aborted || !(error instanceof TypeError)) throw error;
    throw new ApiError('Não foi possível ligar ao Atlas. Verifica a ligação e tenta novamente.', [], 'network_error');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) ?? {};
    if (response.status === 401 && body.detail === 'Entra no Atlas para continuar.' && typeof window !== 'undefined') {
      window.location.replace('/entrar');
    }
    const unavailable = response.status >= 500;
    throw new ApiError(typeof body.detail === 'string' ? body.detail : unavailable
      ? 'O Atlas está temporariamente indisponível. Tenta novamente.'
      : 'Pedido inválido. Verifique os campos e tente novamente.',
      Array.isArray(body.detail) ? body.detail : [], typeof body.code === 'string' ? body.code : unavailable ? 'unavailable' : undefined);
  }
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new ApiError('O servidor devolveu uma resposta inesperada. Tenta novamente.', [], 'invalid_response');
  }
}
export function chartPoints(rows:Record<string,string>[],field:string):[number,number][]{return rows.map(row=>[Date.parse(row.date.length === 10 ? row.date+'T00:00:00Z' : row.date),Number(row[field])]);}
