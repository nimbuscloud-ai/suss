import { Body, Controller, Get, Next, Post, Res } from "@nestjs/common";

interface Renderer {
  render(file: string, res: unknown): Promise<void>;
}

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

  @Post("download")
  async download(@Res() res: any) {
    const file = await this.store.open();
    await this.stream(file, res);
  }

  @Post("rendered")
  async rendered(@Res() res: any) {
    const file = await this.store.open();
    await this.renderer.render(file, res);
  }

  @Post("checked")
  checked(@Body() body: any, @Res() res: any) {
    if (!body.id) {
      res.status(400).json({ error: "id" });
      return;
    }
    if (body.ok) {
      res.json({ ok: true });
    } else {
      res.status(409).json({ ok: false });
    }
  }

  @Post("away")
  away(@Res() res: any) {
    res.redirect("/elsewhere");
  }

  @Post("moved")
  moved(@Res() res: any) {
    res.redirect(301, "/elsewhere");
  }

  @Post("granted")
  async granted(@Body() body: any, @Res() res: any) {
    try {
      if (!body.id) {
        throw new Error("id");
      }
      await this.store.open();
      res.redirect("/granted");
    } catch (error) {
      this.redirectToError(res, error);
      return;
    }
  }

  private store = { open: async () => "file" };

  private declare renderer: Renderer;

  private async stream(file: string, res: any) {
    res.write(file);
    res.end();
  }

  private redirectToError(res: any, error: unknown) {
    res.redirect(`/error?reason=${String(error)}`);
  }
}
