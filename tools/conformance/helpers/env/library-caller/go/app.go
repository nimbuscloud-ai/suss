package main

import "os"

func setting(name string) string {
	return os.Getenv(name)
}

func Region() string {
	return setting("REGION")
}

func Bucket() string {
	return os.Expand("${BUCKET}", setting)
}
