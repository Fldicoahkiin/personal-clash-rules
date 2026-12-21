import { ApiError } from "../api-error";
import { numberOrUndefined, stripUndefined } from "./codec";
import { TEST_URL, type ProxyNode, type SingBoxOutbound } from "./types";

// Adapted from realchendahuang/sub-store-cloudflare under AGPL-3.0.
// Node outbounds only; createSingBoxProfile adds its own selectors, DIRECT and REJECT.
export function renderSingBoxNodeResource(proxies: ProxyNode[]) {
  const outbounds = proxies.map(toSingBoxOutbound).filter(isSingBoxOutbound);
  if (outbounds.length === 0) throw new ApiError(422, "target_unsupported", "sing-box could not represent the normalized nodes");
  return JSON.stringify({ outbounds });
}

export function renderSingBoxJson(proxies: ProxyNode[]) {
  const nodeOutbounds = proxies.map(toSingBoxOutbound).filter(isSingBoxOutbound);
  const tags = nodeOutbounds.map((outbound) => String(outbound.tag));
  if (tags.length === 0) throw new ApiError(422, "target_unsupported", "sing-box could not represent the normalized nodes");

  const outbounds = [
    {
      type: "selector",
      tag: "PROXY",
      outbounds: ["AUTO", ...tags],
      default: "AUTO",
      interrupt_exist_connections: false,
    },
    {
      type: "urltest",
      tag: "AUTO",
      outbounds: tags,
      url: TEST_URL,
      interval: "5m",
      tolerance: 50,
      interrupt_exist_connections: false,
    },
    ...nodeOutbounds,
    { type: "direct", tag: "DIRECT" },
    { type: "block", tag: "REJECT" },
  ];

  return JSON.stringify(
    {
      log: { level: "info" },
      inbounds: [{ type: "mixed", tag: "mixed-in", listen: "127.0.0.1", listen_port: 7890 }],
      outbounds,
      route: { rules: [{ action: "sniff" }], auto_detect_interface: true, final: "PROXY" },
    },
    null,
    2,
  );
}

// sing-box 1.14 has no full-certificate pin (certificate_sha256 arrives in 1.15), so a pinned node only connects when its
// source also allows skipping verification. WireGuard outbounds moved to endpoints in 1.13. Nodes it cannot carry are left out.
export function singBoxCanRepresent(proxy: ProxyNode): boolean {
  if (proxy.fingerprint && !proxy["skip-cert-verify"]) return false;
  // A socks outbound has no TLS settings, and an unknown field stops the whole configuration from loading.
  if (proxy.type === "socks5" && proxy.tls) return false;
  return ["vmess", "vless", "trojan"].includes(proxy.type) ? singBoxTransport(proxy) !== null : true;
}

// mihomo's `network` names the transport; sing-box's `network` limits tcp/udp, and the transport has its own object.
function singBoxTransport(proxy: ProxyNode): Record<string, unknown> | undefined | null {
  if (!proxy.network || proxy.network === "tcp") return undefined;
  if (proxy.network === "ws") {
    const wsOpts = proxy["ws-opts"] as { path?: unknown; headers?: unknown } | undefined;
    return stripUndefined({ type: "ws", path: wsOpts?.path || "/", headers: wsOpts?.headers });
  }
  if (proxy.network === "grpc") {
    const grpcOpts = proxy["grpc-opts"] as { "grpc-service-name"?: unknown } | undefined;
    return stripUndefined({ type: "grpc", service_name: grpcOpts?.["grpc-service-name"] || undefined });
  }
  return null;
}

// sing-box offers UDP on every outbound unless told otherwise; told so, it refuses the packet instead of losing it.
function tcpOnly(proxy: ProxyNode) {
  return proxy.udp === false ? "tcp" : undefined;
}

function bandwidthMbps(value: unknown) {
  return typeof value === "string" ? numberOrUndefined(value.match(/^\s*(\d+(?:\.\d+)?)/)?.[1]) : numberOrUndefined(value);
}

function toSingBoxOutbound(proxy: ProxyNode): SingBoxOutbound | undefined {
  if (proxy.type === "vless") {
    const realityOpts = proxy["reality-opts"] as Record<string, unknown> | undefined;
    return stripUndefined({
      type: "vless",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      uuid: proxy.uuid,
      flow: proxy.flow,
      packet_encoding: "xudp",
      network: tcpOnly(proxy),
      transport: singBoxTransport(proxy) ?? undefined,
      tls: proxy.tls
        ? stripUndefined({
            enabled: true,
            server_name: proxy.servername,
            insecure: proxy["skip-cert-verify"] ? true : undefined,
            utls: { enabled: true, fingerprint: proxy["client-fingerprint"] || "chrome" },
            reality: realityOpts
              ? stripUndefined({ enabled: true, public_key: realityOpts["public-key"], short_id: realityOpts["short-id"] })
              : undefined,
          })
        : undefined,
    });
  }

  if (proxy.type === "hysteria2") {
    return stripUndefined({
      type: "hysteria2",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      password: proxy.password,
      obfs: proxy.obfs ? { type: proxy.obfs, password: proxy["obfs-password"] } : undefined,
      tls: { enabled: true, server_name: proxy.sni, insecure: Boolean(proxy["skip-cert-verify"]) },
    });
  }

  if (proxy.type === "hysteria") {
    return stripUndefined({
      type: "hysteria",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      auth_str: proxy.auth_str,
      up_mbps: bandwidthMbps(proxy.up),
      down_mbps: bandwidthMbps(proxy.down),
      obfs: proxy.obfs ? String(proxy.obfs) : undefined,
      tls: { enabled: true, server_name: proxy.sni, insecure: Boolean(proxy["skip-cert-verify"]) },
    });
  }

  if (proxy.type === "anytls") {
    return stripUndefined({
      type: "anytls",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      password: proxy.password,
      tls: {
        enabled: true,
        server_name: proxy.sni || proxy.servername,
        insecure: Boolean(proxy["skip-cert-verify"]),
        utls: { enabled: true, fingerprint: proxy["client-fingerprint"] || "chrome" },
      },
    });
  }

  if (proxy.type === "tuic") {
    return stripUndefined({
      type: "tuic",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      uuid: proxy.uuid,
      password: proxy.password,
      congestion_control: proxy["congestion-controller"],
      udp_relay_mode: proxy["udp-relay-mode"],
      zero_rtt_handshake: proxy["reduce-rtt"],
      tls: stripUndefined({ enabled: true, server_name: proxy.sni, insecure: Boolean(proxy["skip-cert-verify"]), alpn: Array.isArray(proxy.alpn) ? proxy.alpn : undefined }),
    });
  }

  if (proxy.type === "trojan") {
    return stripUndefined({
      type: "trojan",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      password: proxy.password,
      network: tcpOnly(proxy),
      tls: { enabled: true, server_name: proxy.sni, insecure: Boolean(proxy["skip-cert-verify"]) },
      transport: singBoxTransport(proxy) ?? undefined,
    });
  }

  if (proxy.type === "socks5") {
    return stripUndefined({
      type: "socks",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      version: "5",
      username: proxy.username,
      password: proxy.password,
      network: tcpOnly(proxy),
    });
  }

  if (proxy.type === "http") {
    return stripUndefined({
      type: "http",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      username: proxy.username,
      password: proxy.password,
      tls: proxy.tls
        ? stripUndefined({ enabled: true, server_name: proxy.sni || proxy.servername, insecure: proxy["skip-cert-verify"] ? true : undefined })
        : undefined,
    });
  }

  if (proxy.type === "ss") {
    return stripUndefined({
      type: "shadowsocks",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      method: proxy.cipher,
      password: proxy.password,
      network: tcpOnly(proxy),
    });
  }

  if (proxy.type === "vmess") {
    return stripUndefined({
      type: "vmess",
      tag: proxy.name,
      server: proxy.server,
      server_port: proxy.port,
      uuid: proxy.uuid,
      security: proxy.cipher || "auto",
      alter_id: proxy.alterId,
      network: tcpOnly(proxy),
      tls: proxy.tls
        ? stripUndefined({ enabled: true, server_name: proxy.servername, insecure: proxy["skip-cert-verify"] ? true : undefined })
        : undefined,
      transport: singBoxTransport(proxy) ?? undefined,
    });
  }

  return undefined;
}

function isSingBoxOutbound(input: SingBoxOutbound | undefined): input is SingBoxOutbound {
  return Boolean(input && typeof input.tag === "string");
}
