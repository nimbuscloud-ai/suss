import { Controller, Get, Post, Res } from "@nestjs/common";

@Controller("exports")
export class ExportsController {
  @Post()
  start(@Res() reply: any) {
    reply.code(202).send({ queued: true });
  }

  @Get("missing")
  missing(@Res() reply: any) {
    reply.code(404);
    reply.send({ error: "not found" });
  }
}
