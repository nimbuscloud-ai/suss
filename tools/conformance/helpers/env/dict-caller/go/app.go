package main

import "os"

func setting(name string) string {
	return os.Getenv(name)
}

func nothing(name string) string {
	return ""
}

var sources = map[string]func(string) string{
	"setting": setting,
	"nothing": nothing,
}

func Region() string {
	return setting("REGION")
}

func Bucket(source string) string {
	return sources[source]("BUCKET")
}
