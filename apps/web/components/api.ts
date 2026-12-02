export class ApiError extends Error {
  constructor(message: string, public readonly validation: {loc: (string | number)[]; msg: string}[] = [],
              public readonly code?: string) {
    super(message);
  }
}

export async function api(path: string, options?: RequestInit) {
  const response = await fetch('/api/v1/' + path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && body.detail === 'Entra no Atlas para continuar.' && typeof window !== 'undefined') {
      window.location.replace('/entrar');
    }
    throw new ApiError(typeof body.detail === 'string' ? body.detail : 'Pedido inválido. Verifique os campos e tente novamente.',
      Array.isArray(body.detail) ? body.detail : [], typeof body.code === 'string' ? body.code : undefined);
  }
  return response.status === 204 ? null : response.json();
}
export function chartPoints(rows:Record<string,string>[],field:string):[number,number][]{return rows.map(row=>[Date.parse(row.date.length === 10 ? row.date+'T00:00:00Z' : row.date),Number(row[field])]);}
