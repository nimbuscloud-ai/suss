package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Println(LoadSetting(len(os.Args) > 1))
}
