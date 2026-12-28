"""Reverse proxy in front of the test homeserver: holds every request for a fixed delay before forwarding it, as a
server across the internet would, and counts requests and bytes per access token so each arm's traffic is known.

Runs with the Twisted that Synapse already installs:

    python latency_proxy.py --listen 18761 --upstream 18760 --latency-ms 150

Control endpoints (never forwarded):
    GET  /__spike/stats            every request since the last reset, as JSON
    POST /__spike/reset            forget the recorded requests
    POST /__spike/latency?ms=N     change the delay
"""

import argparse
import hashlib
import json
import time

from twisted.internet import reactor, task
from twisted.web import proxy, resource, server

LOG = []
STATE = {"latency_ms": 0.0}


def token_tag(request):
    """A short, stable tag for the access token that made the request, so records can be split per device."""
    auth = request.getHeader(b"authorization") or b""
    if not auth:
        return ""
    return hashlib.sha256(auth).hexdigest()[:10]


class CountingProxyClient(proxy.ProxyClient):
    def handleStatus(self, version, code, message):
        self.father._spike["status"] = int(code)
        super().handleStatus(version, code, message)

    def handleHeader(self, key, value):
        self.father._spike["resp_header_bytes"] += len(key) + len(value) + 4
        super().handleHeader(key, value)

    def handleResponsePart(self, buffer):
        self.father._spike["resp_bytes"] += len(buffer)
        super().handleResponsePart(buffer)

    def handleResponseEnd(self):
        record = self.father._spike
        if not record.get("done"):
            record["done"] = True
            record["ms"] = round((time.monotonic() - record["t_mono"]) * 1000, 1)
            LOG.append({k: v for k, v in record.items() if k not in ("done", "t_mono")})
        super().handleResponseEnd()


class CountingProxyClientFactory(proxy.ProxyClientFactory):
    protocol = CountingProxyClient


class DelayedReverseProxy(proxy.ReverseProxyResource):
    proxyClientFactoryClass = CountingProxyClientFactory

    def getChild(self, path, request):
        return DelayedReverseProxy(self.host, self.port, self.path + b"/" + path, self.reactor)

    def render(self, request):
        body = request.content.read()
        request.content.seek(0)
        request._spike = {
            "t": time.time(),
            "t_mono": time.monotonic(),
            "method": request.method.decode(),
            "path": request.uri.decode().split("?")[0],
            "token": token_tag(request),
            "req_bytes": len(body)
            + len(request.uri)
            + sum(len(k) + len(x) + 4 for k, values in request.requestHeaders.getAllRawHeaders() for x in values),
            "resp_bytes": 0,
            "resp_header_bytes": 0,
            "status": 0,
        }
        delay = STATE["latency_ms"] / 1000.0
        forward = super().render
        task.deferLater(reactor, delay, forward, request)
        return server.NOT_DONE_YET


class Control(resource.Resource):
    isLeaf = True

    def render_GET(self, request):
        request.setHeader(b"content-type", b"application/json")
        return json.dumps({"latency_ms": STATE["latency_ms"], "requests": LOG}).encode()

    def render_POST(self, request):
        action = request.postpath[0] if request.postpath else b""
        if action == b"reset":
            LOG.clear()
        elif action == b"latency":
            STATE["latency_ms"] = float(request.args[b"ms"][0])
        request.setHeader(b"content-type", b"application/json")
        return json.dumps({"ok": True, "latency_ms": STATE["latency_ms"]}).encode()


class Root(resource.Resource):
    def __init__(self, upstream_port):
        super().__init__()
        self.proxy = DelayedReverseProxy("127.0.0.1", upstream_port, b"")
        self.control = Control()

    def getChildWithDefault(self, path, request):
        if path == b"__spike":
            return self.control
        return self.proxy.getChild(path, request)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--listen", type=int, required=True)
    parser.add_argument("--upstream", type=int, required=True)
    parser.add_argument("--latency-ms", type=float, default=0.0)
    args = parser.parse_args()
    STATE["latency_ms"] = args.latency_ms
    site = server.Site(Root(args.upstream))
    site.displayTracebacks = False
    reactor.listenTCP(args.listen, site, interface="127.0.0.1")
    reactor.run()


if __name__ == "__main__":
    main()
