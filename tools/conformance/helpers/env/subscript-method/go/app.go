// The settings come from struct tags. Go has no method that a subscript runs,
// and this is how a Go program gives each setting its own name.
package main

import "github.com/caarlos0/env/v11"

type settings struct {
	Region string `env:"REGION"`
}

type storage struct {
	Bucket string `env:"BUCKET" envDefault:"local"`
}

type appSettings struct {
	Storage storage `envPrefix:"APP_"`
}

func Region() (string, error) {
	var read settings
	if err := env.Parse(&read); err != nil {
		return "", err
	}
	return read.Region, nil
}

func Bucket() (string, error) {
	read, err := env.ParseAs[appSettings]()
	if err != nil {
		return "", err
	}
	return read.Storage.Bucket, nil
}
