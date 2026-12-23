import { Injectable, NotFoundException } from "@nestjs/common";

@Injectable()
export class ExhibitsService {
  private readonly exhibits = [{ id: 1, name: "Lighthouse lamp" }];

  findAll() {
    return this.exhibits;
  }

  findOne(id: number) {
    const exhibit = this.exhibits.find((one) => one.id === id);
    if (!exhibit) {
      throw new NotFoundException(`Exhibit ${id} not found`);
    }

    return exhibit;
  }

  create(name: string) {
    return { id: 2, name };
  }
}
