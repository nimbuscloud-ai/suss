package main

import (
	"fmt"
	"os"
)

type settingOptions struct {
	name string
}

func setting(options settingOptions) (string, error) {
	value, ok := os.LookupEnv(options.name)
	if !ok {
		return "", fmt.Errorf("%s is missing", options.name)
	}
	return value, nil
}

func Region() (string, error) {
	return setting(settingOptions{name: "REGION"})
}

func Bucket() (string, error) {
	bucket, err := setting(settingOptions{name: "BUCKET"})
	if err != nil {
		return "", err
	}
	return bucket, nil
}
