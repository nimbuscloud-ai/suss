package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Println(Region(len(os.Args) > 1))
}
