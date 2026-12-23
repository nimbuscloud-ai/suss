import { IsNotEmpty, IsString } from "class-validator";

export class CreateExhibitDto {
  @IsString()
  @IsNotEmpty()
  name: string;
}
