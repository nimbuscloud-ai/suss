// A caller can leave out the name because the parameter is variadic, since Go
// has no default for a parameter.
package main

import "os"

func setting(names ...string) string {
	name := "REGION"
	if len(names) > 0 {
		name = names[0]
	}
	return os.Getenv(name)
}

func DefaultRegion() string {
	return setting()
}

func Bucket() string {
	return setting("BUCKET")
}
