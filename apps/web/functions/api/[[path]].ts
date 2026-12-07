interface ServiceBinding {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  API: ServiceBinding;
}

/**
 * 同網域反向代理：透過 Cloudflare 內部 Service Binding 直接呼叫 ledgerflow-api Worker。
 * 不經外部 DNS，零延遲、零 CORS，並完整保留 Cloudflare Access 驗證標頭與 Webhook Authorization 標頭。
 */
export const onRequest = async (context: { request: Request; env: Env }): Promise<Response> => {
  return context.env.API.fetch(context.request);
};
