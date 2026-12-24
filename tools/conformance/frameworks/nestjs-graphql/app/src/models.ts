import { ArgsType, Field, ID, InputType, ObjectType } from "@nestjs/graphql";

@ObjectType()
export class Curator {
  @Field(() => ID)
  id: string;

  @Field(() => String)
  name: string;
}

@ObjectType()
export class Exhibit {
  @Field(() => ID)
  id: string;

  @Field(() => String)
  title: string;

  @Field(() => String)
  wing: string;

  curatorId: string | null;

  @Field(() => Boolean)
  closed: boolean;
}

@ObjectType()
export class Pass {
  @Field(() => ID)
  id: string;

  @Field(() => ID)
  exhibitId: string;

  @Field(() => String)
  visitor: string;
}

@ArgsType()
export class ListExhibitsArgs {
  @Field(() => String, { nullable: true })
  wing?: string;
}

@InputType()
export class ReservePassInput {
  @Field(() => ID)
  exhibitId: string;

  @Field(() => String)
  visitor: string;
}
