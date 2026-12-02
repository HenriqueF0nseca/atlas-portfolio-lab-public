"""Stream database exports without retaining the whole result in memory."""
import json
from decimal import Decimal
from typing import Callable

from anyio import CancelScope
from fastapi.encoders import jsonable_encoder
from starlette.concurrency import iterate_in_threadpool, run_in_threadpool
from starlette.responses import StreamingResponse

from .db import Session

EXPORT_BATCH_SIZE = 256


def export_chunks(query, *, csv: Callable | None = None, metadata=None):
    decimal_format = lambda value: format(value, 'f')
    with Session() as db:
        result = db.scalars(query.execution_options(yield_per=EXPORT_BATCH_SIZE))
        try:
            if csv:
                yield csv(())
            else:
                yield json.dumps(jsonable_encoder(metadata), ensure_ascii=False)[:-1] + ',"data":['
            first = True
            for batch in result.partitions(EXPORT_BATCH_SIZE):
                rows = jsonable_encoder(batch, custom_encoder={Decimal: decimal_format if csv else str})
                if csv:
                    yield csv(rows, include_header=False)
                else:
                    yield ('' if first else ',') + json.dumps(rows, ensure_ascii=False)[1:-1]
                first = False
            if not csv:
                yield ']}'
        finally:
            result.close()


async def closing_stream(chunks):
    try:
        async for chunk in iterate_in_threadpool(chunks):
            yield chunk
    finally:
        with CancelScope(shield=True):
            await run_in_threadpool(chunks.close)


class ClosingStreamingResponse(StreamingResponse):
    def __init__(self, chunks, **options):
        super().__init__(closing_stream(chunks), **options)

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            with CancelScope(shield=True):
                await self.body_iterator.aclose()
