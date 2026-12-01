// src/worker.ts — Worker 入口。
// 路由装配在 src/worker/routes.ts；未命中的请求先走图像代理，再交静态资产绑定。
// wrangler.toml 的 main 指向本文件，默认导出必须是带 fetch 的对象。
import { dispatch } from "./worker/routes.ts";
import { resp } from "./worker/http.ts";
import { handleImageRequest } from "./image-routes.ts";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const routed = await dispatch(request, env, ctx);
    if (routed) return routed;

    // 图像侧统一代理：/img/*（Gitee 代理 + 下载 + R2 + gallery）；非 /img/* 返回 null 交回静态兜底。
    const imgResp = await handleImageRequest(request, env);
    if (imgResp) return imgResp;

    if (env.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }

    return resp(
      "Static assets binding 'ASSETS' is missing. Please configure [assets] in wrangler.toml.",
      "text/plain; charset=utf-8",
      500
    );
  },
};
