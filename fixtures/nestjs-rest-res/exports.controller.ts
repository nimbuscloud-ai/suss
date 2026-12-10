import { Controller, Get, Next, Post, Res } from "@nestjs/common";

@Controller("exports")
export class ExportsController {
  @Post()
  start(@Res() res: any) {
    res.status(202).json({ queued: true });
  }

  @Get("missing")
  missing(@Res() res: any) {
    res.status(404);
    res.json({ error: "not found" });
  }

  @Get("cached")
  cached(@Res({ passthrough: true }) res: any) {
    res.status(203);
    return { cached: true };
  }

  @Get("plain")
  plain(@Res({ passthrough: true }) res: any) {
    res.setHeader("Cache-Control", "no-store");
    return { cached: false };
  }

  @Get("forgotten")
  forgotten(@Res() res: any) {
    return { neverSent: true };
  }

  @Get("next")
  forward(@Next() next: () => void) {
    next();
  }

  @Get("returned")
  returned() {
    return { ok: true };
  }
}
