import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Redirect,
  Res,
  UseFilters,
  UseGuards,
} from "@nestjs/common";

import { AuthGuard } from "./auth.guard";
import { CreateExhibitDto } from "./createExhibit.dto";
import { ExhibitsService } from "./exhibits.service";
import { StaffOnlyFilter } from "./staffOnly.filter";

import type { Response } from "express";

@Controller("exhibits")
export class ExhibitsController {
  constructor(private readonly exhibits: ExhibitsService) {}

  @Get()
  findAll() {
    return this.exhibits.findAll();
  }

  @Get("featured")
  @Redirect("/api/exhibits/1", 301)
  featured() {}

  @Get("archive")
  archive() {
    throw new HttpException("The archive has closed", HttpStatus.GONE);
  }

  @Get("storage")
  @UseFilters(StaffOnlyFilter)
  storage() {
    throw new ForbiddenException();
  }

  @Get("queue")
  queue(@Res() res: Response) {
    res.status(202).json({ waiting: 4 });
  }

  @Get(":id")
  findOne(@Param("id", ParseIntPipe) id: number) {
    return this.exhibits.findOne(id);
  }

  @Post()
  create(@Body() body: CreateExhibitDto) {
    return this.exhibits.create(body.name);
  }

  @Put(":id")
  @UseGuards(AuthGuard)
  rename(@Param("id") id: string) {
    return { id };
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@Param("id") _id: string) {}
}
