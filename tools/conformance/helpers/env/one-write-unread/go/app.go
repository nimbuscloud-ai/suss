package main

import "os"

func Region(given string) string {
	name := "REGION"
	if given != "" {
		name = given
	}
	return os.Getenv(name)
}
