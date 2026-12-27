package main

import "os"

func setting(name string) string {
	name = "APP_" + name
	return os.Getenv(name)
}

func Region() string {
	return setting("REGION")
}

func Bucket() string {
	return setting("BUCKET")
}
