import { Controller, Get, Query } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";

import { Member } from "./entities.js";

import type { Repository } from "typeorm";

// The entity's DeleteDateColumn makes every read filter on deletedAt, and
// withDeleted takes the filter off.
@Controller("members")
export class MembersController {
  constructor(
    @InjectRepository(Member) private readonly members: Repository<Member>,
  ) {}

  @Get()
  listMembers() {
    return this.members.find();
  }

  @Get("named")
  findMembers(@Query("name") name: string) {
    return this.members.find({ where: { name } });
  }

  @Get("all")
  listAllMembers() {
    return this.members.find({ withDeleted: true });
  }
}
