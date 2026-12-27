package main

import "os"

func setting(name string) string {
	return os.Getenv(name)
}

func Region() string {
	return setting("REGION")
}

func DynamicSetting(name string) string {
	return setting(name)
}
