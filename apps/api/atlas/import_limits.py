"""Reject oversized imports before parsing their JSON."""
import re

from starlette.responses import JSONResponse

IMPORT_PATH = re.compile(r'/api/v1/(?:portfolio-imports|portfolios/[^/]+/(?:imports|cash-imports))(?:/preview)?')
MAX_IMPORT_BYTES = 1024 * 1024


class ImportBodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or scope['method'] != 'POST' or not IMPORT_PATH.fullmatch(scope['path']):
            await self.app(scope, receive, send)
            return
        body = bytearray()
        more = True
        while more:
            chunk = await receive()
            if chunk['type'] == 'http.disconnect':
                return
            if len(body) + len(chunk['body']) > MAX_IMPORT_BYTES:
                await JSONResponse({'detail': 'O pedido de importação excede 1 MiB.', 'code': 'import_too_large'},
                                   status_code=413, headers={'Cache-Control': 'private, no-store'})(scope, receive, send)
                return
            body.extend(chunk['body'])
            more = chunk.get('more_body', False)

        async def replay():
            nonlocal body
            if body is None:
                return await receive()
            data, body = bytes(body), None
            return {'type': 'http.request', 'body': data, 'more_body': False}

        await self.app(scope, replay, send)
