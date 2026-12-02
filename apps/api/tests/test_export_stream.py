import asyncio

from atlas.export_stream import ClosingStreamingResponse


def test_stream_releases_generator_when_client_stops_reading():
    async def request():
        closed = []
        disconnected = asyncio.Event()

        def lines():
            try:
                yield 'header\n'
                yield 'first row\n'
                raise AssertionError('The database cursor must stop reading after disconnect')
            finally:
                closed.append(True)

        async def receive():
            await disconnected.wait()
            return {'type': 'http.disconnect'}

        async def send(message):
            if message['type'] == 'http.response.body':
                disconnected.set()
                await asyncio.Future()

        response = ClosingStreamingResponse(lines())
        await response({'type': 'http', 'asgi': {'spec_version': '2.3'}}, receive, send)
        assert closed == [True]

    asyncio.run(request())
