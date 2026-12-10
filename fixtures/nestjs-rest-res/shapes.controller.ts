import fs from "node:fs";

import { Controller, Get, Next, Query, Res } from "@nestjs/common";

declare const stream: { on(event: string, fn: () => void): void };
declare const load: () => Promise<{ id: string }>;

@Controller("shapes")
export class ShapesController {
  @Get("choice")
  choice(@Query("x") x: string, @Res() res: any) {
    return x ? res.json({ a: 1 }) : res.json({ b: 2 });
  }

  @Get("choice-status")
  choiceStatus(@Query("x") x: string, @Res() res: any) {
    return x ? res.json({ a: 1 }) : res.status(404).json({ error: "gone" });
  }

  @Get("and")
  and(@Query("x") x: string, @Res() res: any) {
    x && res.json({ a: 1 });
  }

  @Get("choice-next")
  choiceNext(@Query("x") x: string, @Res() res: any, @Next() next: any) {
    return x ? res.json({ a: 1 }) : next(new Error("no"));
  }

  @Get("stream")
  streamed(@Res() res: any) {
    stream.on("end", () => res.end());
  }

  @Get("file")
  file(@Res() res: any) {
    fs.readFile("/var/data/report", (err, data) => {
      if (err) {
        return res.status(500).end();
      }
      res.send(data);
    });
  }

  @Get("then")
  then(@Res() res: any) {
    load().then((data) => res.json(data));
  }
}
