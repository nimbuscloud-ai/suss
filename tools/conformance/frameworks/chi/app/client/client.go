// Package client calls every route of the shop.
package client

import (
	"errors"
	"io"
	"net/http"
)

const shop = "https://shop.example.com"

var ErrNoOrder = errors.New("no such order")

type Client struct{ HTTP *http.Client }

func (c *Client) Order(id string) (*http.Response, error) {
	resp, err := c.HTTP.Get(shop + "/orders/" + id)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNoOrder
	}
	return resp, nil
}

func (c *Client) Create(body io.Reader) error {
	resp, err := c.HTTP.Post(shop+"/orders", "application/json", body)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusBadRequest {
		return errors.New("refused")
	}
	return nil
}

func (c *Client) CreateRendered(body io.Reader) error {
	resp, err := c.HTTP.Post(shop+"/rendered", "application/json", body)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnprocessableEntity {
		return errors.New("refused")
	}
	return nil
}

func (c *Client) send(method, path string) (*http.Response, error) {
	req, err := http.NewRequest(method, shop+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Key", "1")
	return c.HTTP.Do(req)
}

func (c *Client) Remove(id string) (*http.Response, error) { return c.send("DELETE", "/orders/"+id) }
func (c *Client) PutMethod() (*http.Response, error)       { return c.send("PUT", "/method") }
func (c *Client) PatchMethod() (*http.Response, error)     { return c.send("PATCH", "/method") }
func (c *Client) Settings() (*http.Response, error)        { return c.send("PUT", "/account/settings") }
func (c *Client) Unpublish(slug string) (*http.Response, error) {
	return c.send("DELETE", "/articles/"+slug)
}

func Orders() (*http.Response, error)        { return http.Get(shop + "/orders") }
func Any() (*http.Response, error)           { return http.Head(shop + "/any") }
func Literal() (*http.Response, error)       { return http.Get(shop + "/literal") }
func Factory() (*http.Response, error)       { return http.Get(shop + "/factory") }
func Health() (*http.Response, error)        { return http.Get(shop + "/health") }
func HeaderTwice() (*http.Response, error)   { return http.Get(shop + "/header-twice") }
func StatusTooLate() (*http.Response, error) { return http.Get(shop + "/status-too-late") }
func PlainText() (*http.Response, error)     { return http.Get(shop + "/plain-text") }
func NoContent() (*http.Response, error)     { return http.Get(shop + "/no-content") }
func Redirect() (*http.Response, error)      { return http.Get(shop + "/redirect") }
func Flushes() (*http.Response, error)       { return http.Get(shop + "/flushes") }
func Nothing() (*http.Response, error)       { return http.Get(shop + "/nothing") }
func Articles() (*http.Response, error)      { return http.Get(shop + "/articles/") }
func Comments(slug string) (*http.Response, error) {
	return http.Get(shop + "/articles/" + slug + "/comments/")
}
func Comment(slug string, body io.Reader) (*http.Response, error) {
	return http.Post(shop+"/articles/"+slug+"/comments/", "application/json", body)
}
func Account() (*http.Response, error)    { return http.Get(shop + "/account") }
func AfterGroup() (*http.Response, error) { return http.Get(shop + "/after-group") }
func Admin() (*http.Response, error)      { return http.Get(shop + "/admin/") }
func AdminOrder(id string) (*http.Response, error) {
	return http.Get(shop + "/admin/orders/" + id)
}
