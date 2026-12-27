// A caller passes nil to get the default function, since Go has no default for
// a parameter.
package main

import "os"

func plain(name string) string {
	return os.Getenv(name)
}

func prefixed(name string) string {
	return os.Getenv("APP_" + name)
}

func withDefault(name string, read func(string) string) string {
	if read == nil {
		read = plain
	}
	return read(name)
}

func Region() string {
	return withDefault("REGION", nil)
}

func Bucket() string {
	return withDefault("BUCKET", prefixed)
}
