import "reflect-metadata";

import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ClientsModule, Transport } from "@nestjs/microservices";

import { OrdersController, PackingController } from "./orders.controller";

const port = Number(process.env.PORT ?? 3000);
const options = { host: "127.0.0.1", port: port + 1 };

@Module({
  imports: [
    ClientsModule.register([
      { name: "PACKING", transport: Transport.TCP, options },
    ]),
  ],
  controllers: [OrdersController, PackingController],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: false });
  app.connectMicroservice({ transport: Transport.TCP, options });
  await app.startAllMicroservices();
  await app.listen(port);
}

bootstrap();
