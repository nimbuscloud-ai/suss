package main

import "os"

func setting(service, key string) string {
	return os.Getenv(service + "_" + key)
}

func OrdersHost() string {
	return setting("ORDERS", "HOST")
}

func UsersPort() string {
	return setting("USERS", "PORT")
}
